import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import type {
  FixHandoffPack,
  FixHandoffTask,
  HandoffFormat,
  HandoffTargetAgent,
  Severity,
  TestCaseRecord,
} from "@torve-qa/shared";
import { safeParseJsonArray } from "../agents/types";
import type { DbContext } from "../db/client";
import type { EvidenceStore } from "../evidence";
import {
  buildRequirementTraceability,
  calculateScoreBreakdown,
  correlateRootCauses,
} from "../scoring";
import { GITLEAKS_RULES, redactSecret } from "../tools/secret-scanner";

const AGENT_INSTRUCTIONS: Record<HandoffTargetAgent, string> = {
  generic:
    "Fix each task below in priority order (P0 first). Keep changes minimal, add tests where appropriate, and preserve existing behavior.",
  claude_code:
    "Work methodically through P0 → P1 → P2. Read the suspected files before editing, apply minimal surgical fixes, and run existing tests after each change.",
  codex:
    "Apply targeted patches for every listed task starting at P0. Verify with typecheck/tests after patching and summarize the exact root causes resolved.",
  antigravity:
    "Batch file reads across suspected files, fix all P0 blockers first, then P1/P2, and verify via typecheck, unit tests, and a Smart Retest run.",
  opencode:
    "Resolve tasks in strict priority order (P0 → P1 → P2). Inspect cited files first, make clean minimal edits, and verify with the project's test command.",
};

const PROOF_EVIDENCE_TYPES = new Set([
  "network_console_dump",
  "api_fuzz_report",
  "db_rls_report",
  "security_report",
  "os_desktop_report",
  "code_proof",
]);

/**
 * Redacts any known secret pattern (Stripe/AWS/OpenAI/Anthropic/GitHub/Postgres/JWT/etc.)
 * plus generic bearer/password assignments so raw credentials NEVER enter a handoff prompt.
 */
export function sanitizeHandoffText(input: string): string {
  if (!input) return "";
  let out = input;

  for (const rule of GITLEAKS_RULES) {
    const re = new RegExp(rule.pattern.source, rule.pattern.flags);
    out = out.replace(re, (match) => redactSecret(match));
  }

  // Extra guard for Bearer tokens & raw key/password query/JSON assignments
  out = out.replace(
    /\b(Bearer\s+)([A-Za-z0-9._~+/=-]{16,})/gi,
    (_m, prefix: string, tok: string) => `${prefix}${redactSecret(tok)}`
  );
  out = out.replace(
    /((?:password|passwd|secret|api[_-]?key|access[_-]?token|service[_-]?role[_-]?key)\s*["']?\s*[:=]\s*["']?)([^\s"',;}\]]{6,})/gi,
    (_m, prefix: string, val: string) => {
      if (val.includes("****") || val === "[REDACTED]") return `${prefix}${val}`;
      return `${prefix}[REDACTED]`;
    }
  );

  return out;
}

function severityToPriority(sev?: string | null): "P0" | "P1" | "P2" {
  if (sev === "critical") return "P0";
  if (sev === "high") return "P1";
  return "P2";
}

function normalizeSeverity(sev?: string | null): Severity {
  if (sev === "critical" || sev === "high" || sev === "medium" || sev === "low") {
    return sev;
  }
  return "medium";
}

function extractEvidenceSnippets(
  evidenceStore: EvidenceStore,
  runId: string,
  testCaseIds: Set<string>,
  maxSnippets = 3
): string[] {
  const records = evidenceStore
    .listByRun(runId)
    .filter(
      (ev) =>
        PROOF_EVIDENCE_TYPES.has(ev.type) &&
        (ev.test_case_id === null || testCaseIds.has(ev.test_case_id))
    );

  const snippets: string[] = [];
  for (const ev of records) {
    if (snippets.length >= maxSnippets) break;
    const artifact = evidenceStore.readArtifactFile(ev);
    if (!artifact) continue;
    const raw = artifact.buffer.toString("utf8");
    const sanitized = sanitizeHandoffText(raw).replace(/\s+/g, " ").trim();
    const clipped =
      sanitized.length > 360 ? `${sanitized.slice(0, 360)}...` : sanitized;
    if (clipped) {
      snippets.push(`[${ev.type}] ${clipped}`);
    }
  }
  return snippets;
}

export async function buildFixHandoff(params: {
  db: DbContext;
  evidenceStore: EvidenceStore;
  runId: string;
  targetAgent?: HandoffTargetAgent;
  priorities?: Array<"P0" | "P1" | "P2">;
}): Promise<FixHandoffPack> {
  const { db, evidenceStore, runId } = params;
  const targetAgent: HandoffTargetAgent = params.targetAgent ?? "generic";
  const allowedPriorities = new Set<"P0" | "P1" | "P2">(
    params.priorities && params.priorities.length > 0
      ? params.priorities
      : ["P0", "P1", "P2"]
  );

  const run = db.getRun(runId);
  if (!run) {
    throw new Error(`Run not found: ${runId}`);
  }

  const testCases = db.listTestCases(runId);
  const evidence = evidenceStore.listByRun(runId);

  let analysis = db.getRunAnalysis(runId);
  if (!analysis) {
    const scoreBreakdown = calculateScoreBreakdown(testCases, evidence);
    const traceability = buildRequirementTraceability([], testCases);
    analysis = await correlateRootCauses({
      runId,
      config: {
        projectName: run.project_name,
        targetType: run.target_type,
        executionMode: run.execution_mode,
        modelPreset: run.model_preset,
        maxParallelAgents: 4,
        credentials: [],
      },
      testCases,
      evidenceList: evidence,
      scoreBreakdown,
      traceability,
    });
  }

  const tcByCode = new Map<string, TestCaseRecord>();
  for (const tc of testCases) {
    tcByCode.set(tc.code, tc);
  }

  const coveredCodes = new Set<string>();
  const allTasks: FixHandoffTask[] = [];
  let idx = 1;

  // 1. Add tasks from correlated root causes first
  for (const rc of analysis.rootCauses) {
    const affected = rc.affectedTestCases;
    const tcIds = new Set<string>();
    const reproSteps: string[] = [];
    for (const code of affected) {
      coveredCodes.add(code);
      const tc = tcByCode.get(code);
      if (tc) {
        tcIds.add(tc.id);
        for (const s of safeParseJsonArray(tc.steps_json).slice(0, 3)) {
          const clean = sanitizeHandoffText(s);
          if (!reproSteps.includes(clean)) reproSteps.push(clean);
        }
      }
    }

    allTasks.push({
      id: `FIX_${String(idx++).padStart(2, "0")}`,
      priority: severityToPriority(rc.severity),
      title: sanitizeHandoffText(rc.title),
      severity: normalizeSeverity(rc.severity),
      category: rc.primaryCategory,
      affectedTestCases: affected,
      suspectedFiles: rc.suspectedFiles.map((f) => sanitizeHandoffText(f)),
      reproSteps:
        reproSteps.length > 0
          ? reproSteps
          : [`Re-run test case(s): ${affected.join(", ")}`],
      evidenceSnippets: extractEvidenceSnippets(evidenceStore, runId, tcIds),
      suggestedFix: sanitizeHandoffText(rc.suggestedFix),
      acceptanceCriteria: `All affected test cases (${affected.join(", ")}) pass without critical/high errors or regressions.`,
    });
  }

  // 2. Add any failed/partial test cases not yet covered by a root cause
  for (const tc of testCases) {
    if (tc.status !== "fail" && tc.status !== "partial") continue;
    if (coveredCodes.has(tc.code)) continue;
    coveredCodes.add(tc.code);

    const priority = severityToPriority(tc.severity);
    const steps = safeParseJsonArray(tc.steps_json)
      .slice(0, 5)
      .map((s) => sanitizeHandoffText(s));
    const tcIds = new Set<string>([tc.id]);

    allTasks.push({
      id: `FIX_${String(idx++).padStart(2, "0")}`,
      priority,
      title: sanitizeHandoffText(tc.title),
      severity: normalizeSeverity(tc.severity),
      category: tc.category,
      affectedTestCases: [tc.code],
      suspectedFiles: tc.target_route ? [sanitizeHandoffText(tc.target_route)] : [],
      reproSteps:
        steps.length > 0
          ? steps
          : [`Execute ${tc.code} against ${run.target_url ?? "target app"}.`],
      evidenceSnippets: extractEvidenceSnippets(evidenceStore, runId, tcIds),
      suggestedFix: sanitizeHandoffText(
        tc.actual
          ? `Resolve failure observed in ${tc.code}: ${tc.actual}`
          : `Investigate and fix ${tc.code} so it meets expected behavior: ${tc.expected}`
      ),
      acceptanceCriteria: sanitizeHandoffText(
        `${tc.code} passes with expected result: ${tc.expected}`
      ),
    });
  }

  // Sort P0 -> P1 -> P2
  const pOrder: Record<"P0" | "P1" | "P2", number> = { P0: 0, P1: 1, P2: 2 };
  const tasks = allTasks
    .filter((t) => allowedPriorities.has(t.priority))
    .sort((a, b) => pOrder[a.priority] - pOrder[b.priority]);

  const score = run.score ?? analysis.scoreBreakdown.finalScore;
  const releaseGate = run.release_gate ?? analysis.scoreBreakdown.releaseGate;
  const verificationHint = `After applying fixes, open Torve QA → Reports → ${run.id} → click "Smart Retest" to verify impacted flows and confirm the score improves without regressions.`;

  const lines: string[] = [
    `# Torve QA Fix Handoff Pack — ${sanitizeHandoffText(run.project_name)}`,
    "",
    `- **Target Agent**: \`${targetAgent}\``,
    `- **Run ID**: \`${run.id}\``,
    `- **Target URL**: ${run.target_url ? `\`${sanitizeHandoffText(run.target_url)}\`` : "N/A"}`,
    `- **Git**: ${run.git_branch ? `\`${run.git_branch}\`` : "N/A"}${run.git_commit ? ` @ \`${run.git_commit.slice(0, 7)}\`` : ""}`,
    `- **Current Score**: **${score}/100** (Release Gate: **${releaseGate}**)`,
    `- **Tasks Included**: ${tasks.length} (${Array.from(allowedPriorities).sort().join(", ")})`,
    "",
    `> ${AGENT_INSTRUCTIONS[targetAgent]}`,
    "",
    "---",
    "",
  ];

  if (tasks.length === 0) {
    lines.push("No failing or partial issues matched the selected priority filter.");
  } else {
    for (const task of tasks) {
      lines.push(`## ${task.id} [${task.priority} · ${task.severity.toUpperCase()}] ${task.title}`);
      lines.push(`- **Category**: \`${task.category}\``);
      lines.push(`- **Affected Test Cases**: ${task.affectedTestCases.map((c) => `\`${c}\``).join(", ")}`);
      if (task.suspectedFiles.length > 0) {
        lines.push(`- **Suspected Files / Routes**: ${task.suspectedFiles.map((f) => `\`${f}\``).join(", ")}`);
      }
      lines.push(`- **Suggested Fix**: ${task.suggestedFix}`);
      lines.push(`- **Acceptance Criteria**: ${task.acceptanceCriteria}`);
      if (task.reproSteps.length > 0) {
        lines.push("- **Repro Steps**:");
        task.reproSteps.forEach((s, i) => lines.push(`  ${i + 1}. ${s}`));
      }
      if (task.evidenceSnippets.length > 0) {
        lines.push("- **Redacted Proof Snippets**:");
        for (const snip of task.evidenceSnippets) {
          lines.push(`  - \`${snip}\``);
        }
      }
      lines.push("");
    }
  }

  lines.push("---");
  lines.push("## Verification & Smart Retest");
  lines.push(verificationHint);

  const markdownPrompt = sanitizeHandoffText(lines.join("\n"));
  const estimatedTokens = Math.ceil(markdownPrompt.length / 4);

  return {
    schemaVersion: "1.0",
    generatedAt: new Date().toISOString(),
    runId: run.id,
    projectName: run.project_name,
    targetUrl: run.target_url ?? null,
    repoPath: run.repo_path ?? null,
    gitBranch: run.git_branch ?? null,
    gitCommit: run.git_commit ?? null,
    score,
    releaseGate,
    targetAgent,
    estimatedTokens,
    tasks,
    verificationHint,
    markdownPrompt,
  };
}

export function saveFixHandoffToDisk(params: {
  pack: FixHandoffPack;
  format: HandoffFormat;
  outputDir: string;
  allowedRoot: string;
  filename?: string;
}): { filePath: string; bytes: number } {
  const rootResolved = resolve(params.allowedRoot);
  const outResolved = resolve(params.outputDir);

  const rootRel = relative(rootResolved, outResolved);
  if (rootRel.startsWith("..") || isAbsolute(rootRel)) {
    throw new Error("Path traversal rejected: outputDir escapes allowed root.");
  }

  const ext = params.format === "json" ? "json" : "md";
  const shortId = params.pack.runId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 12);
  const rawFilename =
    params.filename?.trim() || `torve-qa-fix-handoff-${shortId}.${ext}`;

  const targetPath = resolve(outResolved, rawFilename);
  const fileRel = relative(rootResolved, targetPath);
  if (fileRel.startsWith("..") || isAbsolute(fileRel)) {
    throw new Error("Path traversal rejected: filename escapes allowed root.");
  }

  if (!existsSync(outResolved)) {
    mkdirSync(outResolved, { recursive: true });
  }

  const content =
    params.format === "json"
      ? JSON.stringify(params.pack, null, 2)
      : params.pack.markdownPrompt;

  writeFileSync(targetPath, content, "utf8");
  return {
    filePath: targetPath,
    bytes: Buffer.byteLength(content, "utf8"),
  };
}
