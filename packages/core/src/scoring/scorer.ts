import { existsSync, readFileSync } from "node:fs";
import type {
  CategoryScore,
  CriticalBlocker,
  ReleaseGate,
  RequirementItem,
  RequirementTraceRow,
  ScoreBreakdown,
  ScoreBucketKey,
  TestCaseRecord,
} from "@torve-qa/shared";
import { safeParseJsonArray } from "../agents/types";
import type { EvidenceRecord } from "../evidence/store";

const BUCKET_DEFS: Array<{
  key: ScoreBucketKey;
  label: string;
  baseWeight: number;
}> = [
  { key: "requirement", label: "Requirement Fulfillment", baseWeight: 25 },
  { key: "functional", label: "Functional & Negative E2E", baseWeight: 25 },
  { key: "db_rls", label: "Database & RLS Integrity", baseWeight: 15 },
  { key: "security", label: "Security Hygiene", baseWeight: 15 },
  { key: "stability", label: "API & Runtime Stability", baseWeight: 10 },
  { key: "ui", label: "UI/UX & Responsiveness", baseWeight: 10 },
];

export function mapCategoryToBucket(category: string): ScoreBucketKey {
  const c = category.toLowerCase();
  if (c === "requirement") return "requirement";
  if (c === "functional" || c === "negative" || c === "edge") return "functional";
  if (c === "db_rls") return "db_rls";
  if (c === "security") return "security";
  if (c === "api") return "stability";
  if (c === "ui") return "ui";
  return "functional";
}

function countRuntimeStabilityErrors(evidenceList: EvidenceRecord[]): number {
  const uniqueErrors = new Set<string>();
  for (const ev of evidenceList) {
    if (ev.type !== "network_console_dump") continue;
    if (!existsSync(ev.file_path)) continue;
    try {
      const data = JSON.parse(readFileSync(ev.file_path, "utf8")) as {
        consoleErrors?: string[];
        networkErrors?: Array<{ status?: number; url?: string; errorText?: string }>;
      };
      for (const ce of data.consoleErrors ?? []) {
        uniqueErrors.add(`console:${String(ce).slice(0, 120)}`);
      }
      for (const ne of data.networkErrors ?? []) {
        if ((ne.status ?? 0) >= 500 || ne.errorText) {
          uniqueErrors.add(`net:${ne.status ?? ne.errorText}:${ne.url ?? ""}`);
        }
      }
    } catch {
      // ignore malformed evidence
    }
  }
  return uniqueErrors.size;
}

export function calculateScoreBreakdown(
  testCases: TestCaseRecord[],
  evidenceList: EvidenceRecord[] = []
): ScoreBreakdown {
  const byBucket = new Map<ScoreBucketKey, TestCaseRecord[]>();
  for (const def of BUCKET_DEFS) {
    byBucket.set(def.key, []);
  }
  for (const tc of testCases) {
    const key = mapCategoryToBucket(tc.category);
    byBucket.get(key)!.push(tc);
  }

  const hasRuntimeDumps = evidenceList.some(
    (e) => e.type === "network_console_dump"
  );

  // Determine applicable buckets
  const applicableFlags = new Map<ScoreBucketKey, boolean>();
  let applicableWeightSum = 0;
  for (const def of BUCKET_DEFS) {
    const cases = byBucket.get(def.key)!;
    const isApplicable =
      cases.length > 0 || (def.key === "stability" && hasRuntimeDumps);
    applicableFlags.set(def.key, isApplicable);
    if (isApplicable) {
      applicableWeightSum += def.baseWeight;
    }
  }

  const categories: CategoryScore[] = [];
  let rawScore = 0;

  for (const def of BUCKET_DEFS) {
    const cases = byBucket.get(def.key)!;
    const applicable = applicableFlags.get(def.key) ?? false;
    const effectiveWeight =
      applicable && applicableWeightSum > 0
        ? Number(((def.baseWeight / applicableWeightSum) * 100).toFixed(4))
        : 0;

    let passed = 0;
    let partial = 0;
    let failed = 0;
    let blocked = 0;
    let flakyCount = 0;

    for (const tc of cases) {
      if (tc.status === "pass") passed += 1;
      else if (tc.status === "partial") partial += 1;
      else if (tc.status === "fail") failed += 1;
      else if (tc.status === "blocked") blocked += 1;
      if (tc.is_flaky === 1) flakyCount += 1;
    }

    let earnedPoints = 0;
    if (applicable) {
      if (cases.length > 0) {
        const sumPoints = passed * 1.0 + partial * 0.5;
        earnedPoints = Number(
          (effectiveWeight * (sumPoints / cases.length)).toFixed(4)
        );
      } else if (def.key === "stability" && hasRuntimeDumps) {
        const errCount = countRuntimeStabilityErrors(evidenceList);
        const ratio = Math.max(0, 1 - errCount * 0.2);
        earnedPoints = Number((effectiveWeight * ratio).toFixed(4));
      }
      rawScore += earnedPoints;
    }

    categories.push({
      key: def.key,
      label: def.label,
      baseWeight: def.baseWeight,
      effectiveWeight: Number(effectiveWeight.toFixed(2)),
      earnedPoints: Number(earnedPoints.toFixed(2)),
      totalCases: cases.length,
      passed,
      partial,
      failed,
      blocked,
      flakyCount,
      applicable,
    });
  }

  rawScore = Number(rawScore.toFixed(2));

  // Totals
  const totals = {
    total: testCases.length,
    passed: testCases.filter((t) => t.status === "pass").length,
    partial: testCases.filter((t) => t.status === "partial").length,
    failed: testCases.filter((t) => t.status === "fail").length,
    blocked: testCases.filter((t) => t.status === "blocked").length,
    flaky: testCases.filter((t) => t.is_flaky === 1).length,
  };

  // Critical Blocker Release Gate (flaky passes do NOT trigger blocker!)
  const criticalBlockers: CriticalBlocker[] = testCases
    .filter(
      (tc) =>
        tc.status === "fail" &&
        tc.severity === "critical" &&
        tc.is_flaky !== 1
    )
    .map((tc) => ({
      testCaseId: tc.id,
      code: tc.code,
      title: tc.title,
      category: tc.category,
      actual: tc.actual ?? "Critical defect reported.",
    }));

  const hasHighFail = testCases.some(
    (tc) =>
      tc.status === "fail" && tc.severity === "high" && tc.is_flaky !== 1
  );

  let releaseGate: ReleaseGate = "NEEDS_FIXES";
  let finalScore = Math.round(rawScore);
  let cappedByBlocker = false;

  if (criticalBlockers.length > 0) {
    releaseGate = "BLOCKED";
    if (finalScore > 60) {
      cappedByBlocker = true;
      finalScore = 60;
    }
  } else if (finalScore >= 85 && !hasHighFail) {
    releaseGate = "READY";
  } else {
    releaseGate = "NEEDS_FIXES";
  }

  return {
    rawScore,
    finalScore: Math.max(0, Math.min(100, finalScore)),
    cappedByBlocker,
    releaseGate,
    criticalBlockers,
    categories,
    totals,
  };
}

export function buildRequirementTraceability(
  requirements: RequirementItem[],
  testCases: TestCaseRecord[]
): RequirementTraceRow[] {
  const byReq = new Map<string, { text: string; cases: TestCaseRecord[] }>();

  for (const req of requirements) {
    byReq.set(req.id, { text: req.text, cases: [] });
  }

  for (const tc of testCases) {
    const reqIds = safeParseJsonArray(tc.requirement_ids_json);
    for (const rid of reqIds) {
      let bucket = byReq.get(rid);
      if (!bucket) {
        bucket = { text: tc.title, cases: [] };
        byReq.set(rid, bucket);
      }
      bucket.cases.push(tc);
    }
  }

  const rows: RequirementTraceRow[] = [];
  for (const [requirementId, entry] of byReq.entries()) {
    const codes = entry.cases.map((c) => c.code);
    let status: RequirementTraceRow["status"] = "untested";
    if (entry.cases.length > 0) {
      if (entry.cases.some((c) => c.status === "fail")) {
        status = "failed";
      } else if (
        entry.cases.some((c) => c.status === "partial" || c.status === "blocked")
      ) {
        status = "partial";
      } else if (entry.cases.every((c) => c.status === "pass")) {
        status = "verified";
      }
    }
    rows.push({
      requirementId,
      text: entry.text,
      status,
      testCaseCodes: codes,
    });
  }

  return rows;
}
