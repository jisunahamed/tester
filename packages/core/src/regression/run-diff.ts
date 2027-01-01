import type {
  CategoryScoreDelta,
  RunDiffResult,
  RunDiffVerdict,
  TestCaseDiffItem,
  TestCaseDiffStatus,
} from "@torve-qa/shared";
import type { DbContext } from "../db/client";
import { calculateScoreBreakdown } from "../scoring/scorer";

const DIFF_SORT_ORDER: Record<TestCaseDiffStatus, number> = {
  regressed: 0,
  fixed: 1,
  still_failing: 2,
  newly_flaky: 3,
  added: 4,
  still_passing: 5,
  removed: 6,
  other: 7,
};

function isFailLike(status?: string): boolean {
  return status === "fail" || status === "partial" || status === "blocked";
}

export function compareRuns(
  db: DbContext,
  baseRunId: string,
  targetRunId: string
): RunDiffResult {
  const baseRun = db.getRun(baseRunId);
  const targetRun = db.getRun(targetRunId);
  if (!baseRun) throw new Error(`Base run not found: ${baseRunId}`);
  if (!targetRun) throw new Error(`Target run not found: ${targetRunId}`);

  const baseCases = db.listTestCases(baseRunId);
  const targetCases = db.listTestCases(targetRunId);

  const baseBreakdown =
    db.getRunAnalysis(baseRunId)?.scoreBreakdown ??
    calculateScoreBreakdown(baseCases);
  const targetBreakdown =
    db.getRunAnalysis(targetRunId)?.scoreBreakdown ??
    calculateScoreBreakdown(targetCases);

  const baseScore = baseRun.score ?? baseBreakdown.finalScore;
  const targetScore = targetRun.score ?? targetBreakdown.finalScore;
  const scoreDelta = targetScore - baseScore;
  const costDeltaUsd = Number(
    ((targetRun.total_cost_usd ?? 0) - (baseRun.total_cost_usd ?? 0)).toFixed(6)
  );

  // 6-category deltas
  const baseCatMap = new Map(baseBreakdown.categories.map((c) => [c.key, c]));
  const categoryDeltas: CategoryScoreDelta[] = targetBreakdown.categories.map(
    (tc) => {
      const bc = baseCatMap.get(tc.key);
      const basePoints = bc?.earnedPoints ?? 0;
      const targetPoints = tc.earnedPoints;
      return {
        key: tc.key,
        label: tc.label,
        basePoints,
        targetPoints,
        deltaPoints: Number((targetPoints - basePoints).toFixed(2)),
        baseEffectiveWeight: bc?.effectiveWeight ?? 0,
        targetEffectiveWeight: tc.effectiveWeight,
      };
    }
  );

  const baseByCode = new Map(baseCases.map((c) => [c.code, c]));
  const targetByCode = new Map(targetCases.map((c) => [c.code, c]));
  const allCodes = Array.from(
    new Set([...baseByCode.keys(), ...targetByCode.keys()])
  );

  const summary = {
    fixed: 0,
    regressed: 0,
    stillFailing: 0,
    stillPassing: 0,
    added: 0,
    removed: 0,
    newlyFlaky: 0,
  };

  const items: TestCaseDiffItem[] = [];

  for (const code of allCodes) {
    const b = baseByCode.get(code);
    const t = targetByCode.get(code);
    let diffStatus: TestCaseDiffStatus = "other";

    if (b && !t) {
      diffStatus = "removed";
      summary.removed += 1;
    } else if (!b && t) {
      diffStatus = "added";
      summary.added += 1;
    } else if (b && t) {
      if (b.status === "pass" && isFailLike(t.status)) {
        diffStatus = "regressed";
        summary.regressed += 1;
      } else if (isFailLike(b.status) && t.status === "pass") {
        diffStatus = "fixed";
        summary.fixed += 1;
      } else if (t.is_flaky === 1 && b.is_flaky !== 1 && t.status === "pass") {
        diffStatus = "newly_flaky";
        summary.newlyFlaky += 1;
      } else if (isFailLike(b.status) && isFailLike(t.status)) {
        diffStatus = "still_failing";
        summary.stillFailing += 1;
      } else if (b.status === "pass" && t.status === "pass") {
        diffStatus = "still_passing";
        summary.stillPassing += 1;
      }
    }

    const ref = t ?? b!;
    items.push({
      code,
      title: ref.title,
      category: ref.category,
      agentType: ref.agent_type,
      baseStatus: b?.status,
      targetStatus: t?.status,
      baseSeverity: b?.severity ?? undefined,
      targetSeverity: t?.severity ?? undefined,
      targetActual: t?.actual ?? undefined,
      diffStatus,
    });
  }

  items.sort(
    (a, b) => DIFF_SORT_ORDER[a.diffStatus] - DIFF_SORT_ORDER[b.diffStatus]
  );

  let verdict: RunDiffVerdict = "UNCHANGED";
  if (
    (summary.regressed > 0 && summary.fixed === 0) ||
    (scoreDelta < 0 && summary.regressed > 0)
  ) {
    verdict = "REGRESSED";
  } else if (summary.regressed > 0 && summary.fixed > 0) {
    verdict = "MIXED";
  } else if (scoreDelta > 0 || summary.fixed > 0) {
    verdict = "IMPROVED";
  }

  return {
    baseRun: {
      id: baseRun.id,
      projectName: baseRun.project_name,
      score: baseScore,
      releaseGate: baseRun.release_gate ?? baseBreakdown.releaseGate,
      totalCostUsd: baseRun.total_cost_usd ?? 0,
      gitCommit: baseRun.git_commit,
      gitBranch: baseRun.git_branch,
      startedAt: baseRun.started_at,
    },
    targetRun: {
      id: targetRun.id,
      projectName: targetRun.project_name,
      score: targetScore,
      releaseGate: targetRun.release_gate ?? targetBreakdown.releaseGate,
      totalCostUsd: targetRun.total_cost_usd ?? 0,
      gitCommit: targetRun.git_commit,
      gitBranch: targetRun.git_branch,
      startedAt: targetRun.started_at,
    },
    verdict,
    scoreDelta,
    costDeltaUsd,
    summary,
    categoryDeltas,
    items,
  };
}
