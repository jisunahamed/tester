import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  CorrelatedRootCauseSchema,
  RoadmapItemSchema,
  type AuditConfig,
  type CorrelatedRootCause,
  type RequirementTraceRow,
  type RoadmapItem,
  type RunAnalysis,
  type ScoreBreakdown,
  type Severity,
  type TestCaseRecord,
} from "@torve-qa/shared";
import { safeParseJsonArray } from "../agents/types";
import type { EvidenceRecord } from "../evidence/store";
import type { TorveModelRouter } from "../llm/router";

const CorrelationOutputSchema = z.object({
  executiveSummary: z.string(),
  rootCauses: z.array(CorrelatedRootCauseSchema),
  roadmap: z.object({
    p0: z.array(RoadmapItemSchema),
    p1: z.array(RoadmapItemSchema),
    p2: z.array(RoadmapItemSchema),
  }),
});

export interface DefectCluster {
  key: string;
  cases: TestCaseRecord[];
  agents: string[];
  highestSeverity: Severity;
}

const SEV_RANK: Record<Severity, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
};

function extractResourceStem(tc: TestCaseRecord): string {
  const raw = `${tc.target_route ?? ""} ${tc.title ?? ""}`.toLowerCase();
  const routeMatch = raw.match(/\/(?:api\/)?([a-z0-9_-]{3,})/);
  if (routeMatch) {
    return routeMatch[1].replace(/s$/, "");
  }
  const tableMatch = raw.match(/\b(orders|payments|users|profiles|notes|auth|login|dashboard|settings|checkout)\b/);
  if (tableMatch) {
    return tableMatch[1].replace(/s$/, "");
  }
  return tc.category;
}

export function preClusterDefects(testCases: TestCaseRecord[]): DefectCluster[] {
  const defective = testCases.filter(
    (tc) => tc.status === "fail" || tc.status === "partial"
  );
  if (defective.length === 0) return [];

  const byKey = new Map<string, TestCaseRecord[]>();
  const codeToKey = new Map<string, string>();

  for (const tc of defective) {
    const deps = safeParseJsonArray(tc.depends_on_json);
    const parentKey = deps.map((d) => codeToKey.get(d)).find(Boolean);
    const key = parentKey ?? extractResourceStem(tc);

    codeToKey.set(tc.code, key);
    const list = byKey.get(key) ?? [];
    list.push(tc);
    byKey.set(key, list);
  }

  const clusters: DefectCluster[] = [];
  for (const [key, cases] of byKey.entries()) {
    let highest: Severity = "low";
    for (const c of cases) {
      const sev = (c.severity ?? "medium") as Severity;
      if (SEV_RANK[sev] > SEV_RANK[highest]) {
        highest = sev;
      }
    }
    const agents = Array.from(new Set(cases.map((c) => c.agent_type)));
    clusters.push({ key, cases, agents, highestSeverity: highest });
  }

  clusters.sort(
    (a, b) => SEV_RANK[b.highestSeverity] - SEV_RANK[a.highestSeverity]
  );
  return clusters;
}

function buildDeterministicAnalysis(
  runId: string,
  scoreBreakdown: ScoreBreakdown,
  traceability: RequirementTraceRow[],
  clusters: DefectCluster[]
): RunAnalysis {
  if (clusters.length === 0) {
    return {
      runId,
      scoreBreakdown,
      traceability,
      rootCauses: [],
      roadmap: { p0: [], p1: [], p2: [] },
      executiveSummary: `All checks passed cleanly with a final score of ${scoreBreakdown.finalScore}/100 (${scoreBreakdown.releaseGate}).`,
      generatedAt: new Date().toISOString(),
    };
  }

  const rootCauses: CorrelatedRootCause[] = clusters.map((cluster) => {
    const codes = cluster.cases.map((c) => c.code);
    const title = `Issue cluster around "${cluster.key}" (${codes.join(", ")})`;
    const explanation = cluster.cases
      .map((c) => `[${c.code}/${c.agent_type}] ${c.actual ?? c.title}`)
      .join(" | ");
    return {
      id: `rc_${randomUUID().slice(0, 8)}`,
      title,
      severity: cluster.highestSeverity,
      primaryCategory: cluster.cases[0].category,
      affectedTestCases: codes,
      correlatedAgents: cluster.agents,
      rootCauseExplanation: explanation,
      suggestedFix: `Resolve root defect affecting "${cluster.key}" across ${cluster.agents.join(", ")} and re-verify ${codes.join(", ")}.`,
      suspectedFiles: cluster.cases
        .map((c) => c.target_route)
        .filter((r): r is string => Boolean(r)),
    };
  });

  const p0: RoadmapItem[] = [];
  const p1: RoadmapItem[] = [];
  const p2: RoadmapItem[] = [];

  for (const rc of rootCauses) {
    const item: RoadmapItem = {
      priority:
        rc.severity === "critical" || rc.severity === "high"
          ? "P0"
          : rc.severity === "medium"
            ? "P1"
            : "P2",
      title: rc.title,
      reason: rc.rootCauseExplanation.slice(0, 180),
      linkedTestCases: rc.affectedTestCases,
      effortHint: rc.correlatedAgents.length > 1 ? "medium" : "low",
    };
    if (item.priority === "P0") p0.push(item);
    else if (item.priority === "P1") p1.push(item);
    else p2.push(item);
  }

  const executiveSummary = `Final Score: ${scoreBreakdown.finalScore}/100 (Raw: ${scoreBreakdown.rawScore}, Gate: ${scoreBreakdown.releaseGate}). Found ${rootCauses.length} correlated defect cluster(s) across ${scoreBreakdown.totals.failed} failed and ${scoreBreakdown.totals.partial} partial test case(s)${
    scoreBreakdown.cappedByBlocker
      ? ` — score capped at 60 due to ${scoreBreakdown.criticalBlockers.length} critical blocker(s).`
      : "."
  }`;

  return {
    runId,
    scoreBreakdown,
    traceability,
    rootCauses,
    roadmap: { p0, p1, p2 },
    executiveSummary,
    generatedAt: new Date().toISOString(),
  };
}

export async function correlateRootCauses(opts: {
  runId: string;
  config: AuditConfig;
  testCases: TestCaseRecord[];
  evidenceList: EvidenceRecord[];
  scoreBreakdown: ScoreBreakdown;
  traceability: RequirementTraceRow[];
  router?: TorveModelRouter;
  signal?: AbortSignal;
}): Promise<RunAnalysis> {
  const clusters = preClusterDefects(opts.testCases);

  if (clusters.length === 0 || !opts.router) {
    return buildDeterministicAnalysis(
      opts.runId,
      opts.scoreBreakdown,
      opts.traceability,
      clusters
    );
  }

  // Attempt single-shot orchestrator synthesis; fall back deterministically on any failure
  try {
    const clusterSummary = clusters.map((c) => ({
      stem: c.key,
      highestSeverity: c.highestSeverity,
      agents: c.agents,
      cases: c.cases.map((tc) => ({
        code: tc.code,
        category: tc.category,
        agent: tc.agent_type,
        severity: tc.severity,
        targetRoute: tc.target_route,
        actual: tc.actual,
      })),
    }));

    const res = await opts.router.generate({
      runId: opts.runId,
      role: "orchestrator",
      preset: opts.config.modelPreset,
      request: {
        messages: [
          {
            role: "system",
            content:
              "You are Torve QA's Principal Architect. Synthesize pre-clustered multi-agent QA failures into crisp root causes, a P0/P1/P2 fix roadmap, and a concise executive summary.",
          },
          {
            role: "user",
            content: JSON.stringify({
              project: opts.config.projectName,
              finalScore: opts.scoreBreakdown.finalScore,
              releaseGate: opts.scoreBreakdown.releaseGate,
              criticalBlockers: opts.scoreBreakdown.criticalBlockers.map(
                (b) => b.code
              ),
              clusters: clusterSummary,
            }),
          },
        ],
        schema: CorrelationOutputSchema,
        signal: opts.signal,
      },
    });

    const parsed = CorrelationOutputSchema.parse(res.object);
    return {
      runId: opts.runId,
      scoreBreakdown: opts.scoreBreakdown,
      traceability: opts.traceability,
      rootCauses: parsed.rootCauses,
      roadmap: parsed.roadmap,
      executiveSummary: parsed.executiveSummary,
      generatedAt: new Date().toISOString(),
    };
  } catch {
    return buildDeterministicAnalysis(
      opts.runId,
      opts.scoreBreakdown,
      opts.traceability,
      clusters
    );
  }
}
