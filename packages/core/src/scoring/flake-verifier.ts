import type { AgentType, AuditConfig, TestCaseRecord } from "@torve-qa/shared";
import type { SubAgentRegistry } from "../agents/registry";
import { pickAgentColor } from "../browser/cursor-overlay";
import type { HybridBrowserPool } from "../browser/pool";
import type { DbContext } from "../db/client";
import type { EvidenceStore } from "../evidence/store";
import type { TorveModelRouter } from "../llm/router";
import type { RunController } from "../runner/run-controller";
import type { WsHub } from "../ws/hub";

export interface ReverifyOptions {
  runId: string;
  config: AuditConfig;
  testCases: TestCaseRecord[];
  registry: SubAgentRegistry;
  router: TorveModelRouter;
  browserPool: HybridBrowserPool;
  evidenceStore: EvidenceStore;
  hub: WsHub;
  db: DbContext;
  runController: RunController;
  signal: AbortSignal;
  maxRetries?: number;
}

export interface ReverifySummary {
  attempted: number;
  flakyRecovered: number;
  confirmedFails: number;
}

export async function reverifyFailedCases(
  opts: ReverifyOptions
): Promise<ReverifySummary> {
  const maxRetries = opts.maxRetries ?? 1;
  if (maxRetries <= 0 || opts.signal.aborted) {
    return { attempted: 0, flakyRecovered: 0, confirmedFails: 0 };
  }

  const candidates = opts.testCases.filter(
    (tc) =>
      tc.status === "fail" &&
      (tc.severity === "critical" || tc.severity === "high")
  );

  let attempted = 0;
  let flakyRecovered = 0;
  let confirmedFails = 0;

  for (let i = 0; i < candidates.length; i++) {
    if (opts.signal.aborted) break;
    await opts.runController.waitIfPaused(opts.signal);
    if (opts.signal.aborted) break;

    const tc = candidates[i];
    const executor = opts.registry.get(tc.agent_type as AgentType);
    attempted += 1;

    try {
      const retryRes = await executor.execute({
        runId: opts.runId,
        config: opts.config,
        testCase: tc,
        router: opts.router,
        browserPool: opts.browserPool,
        evidenceStore: opts.evidenceStore,
        hub: opts.hub,
        db: opts.db,
        runController: opts.runController,
        signal: opts.signal,
        agentId: `retry_${tc.code.toLowerCase()}`,
        agentName: `Retry-${tc.code}`,
        color: pickAgentColor(i + 5),
      });

      const nextRetryCount = (tc.retry_count ?? 0) + 1;

      if (retryRes.status === "pass") {
        flakyRecovered += 1;
        const actual = `[Flake Verified: failed initially, passed on retry #${nextRetryCount}] ${retryRes.actual}`;
        opts.db.db
          .prepare(
            `UPDATE test_cases
             SET status = 'pass', actual = ?, is_flaky = 1, retry_count = ?, verified_fail = 0
             WHERE id = ?`
          )
          .run(actual, nextRetryCount, tc.id);

        opts.hub.broadcast({
          type: "testcase:updated",
          timestamp: new Date().toISOString(),
          payload: {
            runId: opts.runId,
            testCaseId: tc.id,
            code: tc.code,
            status: "pass",
            severity: tc.severity ?? null,
            actual,
            durationMs: retryRes.durationMs,
          },
        });
      } else {
        confirmedFails += 1;
        const actual = `${tc.actual ?? retryRes.actual} [Confirmed fail after retry #${nextRetryCount}]`;
        opts.db.db
          .prepare(
            `UPDATE test_cases
             SET retry_count = ?, verified_fail = 1, actual = ?
             WHERE id = ?`
          )
          .run(nextRetryCount, actual, tc.id);

        opts.hub.broadcast({
          type: "testcase:updated",
          timestamp: new Date().toISOString(),
          payload: {
            runId: opts.runId,
            testCaseId: tc.id,
            code: tc.code,
            status: "fail",
            severity: tc.severity ?? retryRes.severity ?? null,
            actual,
            durationMs: retryRes.durationMs,
          },
        });
      }
    } catch {
      confirmedFails += 1;
      const nextRetryCount = (tc.retry_count ?? 0) + 1;
      opts.db.db
        .prepare(
          `UPDATE test_cases SET retry_count = ?, verified_fail = 1 WHERE id = ?`
        )
        .run(nextRetryCount, tc.id);
    }
  }

  return { attempted, flakyRecovered, confirmedFails };
}
