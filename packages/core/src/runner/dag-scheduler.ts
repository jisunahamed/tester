import type {
  AgentType,
  AuditConfig,
  Severity,
  TestCaseRecord,
  TestCaseStatus,
} from "@torve-qa/shared";
import { safeParseJsonArray, type SubAgentRegistry, type SubAgentResult } from "../agents";
import { pickAgentColor } from "../browser/cursor-overlay";
import type { HybridBrowserPool } from "../browser/pool";
import type { DbContext } from "../db/client";
import type { EvidenceStore } from "../evidence/store";
import type { TorveModelRouter } from "../llm/router";
import type { WsHub } from "../ws/hub";
import type { RunController } from "./run-controller";

export interface DagSchedulerOptions {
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
  perTestTimeoutMs?: number;
}

export interface DagRunSummary {
  total: number;
  executed: number;
  passed: number;
  partial: number;
  failed: number;
  blocked: number;
  results: Map<string, SubAgentResult>;
}

function deriveAgentName(tc: TestCaseRecord): string {
  if (tc.agent_type === "requirements_auditor") return `Req-${tc.code}`;
  if (tc.agent_type === "ui_inspector") return `UI-${tc.code}`;
  if (tc.category === "negative") return `Fuzz-${tc.code}`;
  if (tc.category === "edge") return `Edge-${tc.code}`;
  if (/auth|login|sign/i.test(tc.title)) return `Auth-${tc.code}`;
  return `Flow-${tc.code}`;
}

function persistTestCaseStatus(
  db: DbContext,
  hub: WsHub,
  tc: TestCaseRecord,
  patch: {
    status: TestCaseStatus;
    actual?: string | null;
    severity?: Severity | null;
    durationMs?: number | null;
  }
): void {
  db.db
    .prepare(
      `UPDATE test_cases
       SET status = ?, actual = ?, severity = ?, duration_ms = ?
       WHERE id = ?`
    )
    .run(
      patch.status,
      patch.actual ?? null,
      patch.severity ?? null,
      patch.durationMs ?? null,
      tc.id
    );

  hub.broadcast({
    type: "testcase:updated",
    timestamp: new Date().toISOString(),
    payload: {
      runId: tc.run_id,
      testCaseId: tc.id,
      code: tc.code,
      status: patch.status,
      severity: patch.severity ?? null,
      actual: patch.actual ?? null,
      durationMs: patch.durationMs ?? null,
    },
  });
}

function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Test case "${label}" timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

export async function runDagSchedule(
  opts: DagSchedulerOptions
): Promise<DagRunSummary> {
  const maxConcurrency = Math.max(
    1,
    Math.min(opts.config.maxParallelAgents || 4, 10)
  );
  const perTestTimeoutMs = opts.perTestTimeoutMs ?? 240_000;

  const remaining = new Map<string, TestCaseRecord>();
  const statusByCode = new Map<string, TestCaseStatus>();
  const results = new Map<string, SubAgentResult>();
  const inFlight = new Set<string>();
  const validCodes = new Set(opts.testCases.map((t) => t.code));
  let agentSeq = 0;

  for (const tc of opts.testCases) {
    remaining.set(tc.code, tc);
    statusByCode.set(tc.code, "pending");
  }

  const emitScore = () => {
    let passed = 0;
    let partial = 0;
    let failed = 0;
    let blocked = 0;
    for (const s of statusByCode.values()) {
      if (s === "pass") passed += 1;
      else if (s === "partial") partial += 1;
      else if (s === "fail") failed += 1;
      else if (s === "blocked") blocked += 1;
    }
    const executed = passed + partial + failed + blocked;
    const total = opts.testCases.length;
    const denom = Math.max(1, passed + partial + failed);
    const provisionalScore = Math.round(((passed + partial * 0.5) / denom) * 100);
    opts.hub.broadcast({
      type: "score:updated",
      timestamp: new Date().toISOString(),
      payload: {
        runId: opts.runId,
        score: total === 0 ? 0 : provisionalScore,
        rawScore: total === 0 ? 0 : provisionalScore,
        releaseGate:
          failed > 0 ? "NEEDS_FIXES" : blocked > 0 ? "NEEDS_FIXES" : "READY",
        executed,
        total,
        passed,
        failed,
        blocked,
        criticalBlockerCount: 0,
      },
    });
  };

  const finalize = (tc: TestCaseRecord, result: SubAgentResult) => {
    statusByCode.set(tc.code, result.status);
    results.set(tc.code, result);
    remaining.delete(tc.code);
    inFlight.delete(tc.code);

    // Evidence Gatekeeper: ensure fail/partial always carry a brief proof notice if empty
    let actual = result.actual;
    if (
      (result.status === "fail" || result.status === "partial") &&
      result.evidenceIds.length === 0
    ) {
      const ev = opts.evidenceStore.saveJsonArtifact({
        runId: opts.runId,
        testCaseId: tc.id,
        type: "verdict_record",
        label: `${tc.code}_verdict`,
        data: {
          code: tc.code,
          status: result.status,
          actual: result.actual,
          severity: result.severity,
        },
      });
      result.evidenceIds.push(ev.id);
    }

    persistTestCaseStatus(opts.db, opts.hub, tc, {
      status: result.status,
      actual,
      severity: result.severity ?? null,
      durationMs: result.durationMs,
    });

    emitScore();
  };

  const inFlightPromises = new Map<string, Promise<void>>();

  while (remaining.size > 0 || inFlight.size > 0) {
    if (opts.signal.aborted) {
      for (const tc of Array.from(remaining.values())) {
        if (!inFlight.has(tc.code)) {
          finalize(tc, {
            status: "blocked",
            actual: "Run aborted by operator.",
            evidenceIds: [],
            durationMs: 0,
          });
        }
      }
      break;
    }

    await opts.runController.waitIfPaused(opts.signal);
    if (opts.signal.aborted) continue;

    // 1. Auto-block any pending tests whose prerequisites failed/blocked or are runtime prod_safe destructive
    let progressed = false;
    for (const tc of Array.from(remaining.values())) {
      if (inFlight.has(tc.code)) continue;

      if (
        opts.config.executionMode === "prod_safe" &&
        tc.requires_destructive === 1
      ) {
        finalize(tc, {
          status: "blocked",
          actual: "Skipped at runtime by prod_safe policy (destructive test).",
          evidenceIds: [],
          durationMs: 0,
        });
        progressed = true;
        continue;
      }

      const deps = safeParseJsonArray(tc.depends_on_json).filter((d) =>
        validCodes.has(d)
      );
      const failedDep = deps.find((d) => {
        const st = statusByCode.get(d);
        return st === "fail" || st === "blocked";
      });
      if (failedDep) {
        finalize(tc, {
          status: "blocked",
          actual: `Skipped: prerequisite ${failedDep} did not pass`,
          evidenceIds: [],
          durationMs: 0,
        });
        progressed = true;
      }
    }

    // 2. Dispatch all ready tests up to maxConcurrency
    const ready: TestCaseRecord[] = [];
    for (const tc of remaining.values()) {
      if (inFlight.has(tc.code)) continue;
      const deps = safeParseJsonArray(tc.depends_on_json).filter((d) =>
        validCodes.has(d)
      );
      const allReady = deps.every((d) => {
        const st = statusByCode.get(d);
        return st === "pass" || st === "partial";
      });
      if (allReady) ready.push(tc);
    }

    // Sort P0 first, then P1, then P2
    const prioRank: Record<string, number> = { p0: 0, p1: 1, p2: 2 };
    ready.sort(
      (a, b) => (prioRank[a.priority] ?? 9) - (prioRank[b.priority] ?? 9)
    );

    while (ready.length > 0 && inFlight.size < maxConcurrency) {
      const tc = ready.shift()!;
      inFlight.add(tc.code);
      statusByCode.set(tc.code, "running");
      persistTestCaseStatus(opts.db, opts.hub, tc, { status: "running" });

      const color = pickAgentColor(agentSeq++);
      const agentId = `ag_${tc.code.toLowerCase()}_${agentSeq}`;
      const agentName = deriveAgentName(tc);
      const executor = opts.registry.get(tc.agent_type as AgentType);

      const startedAt = Date.now();
      const job = withTimeout(
        executor.execute({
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
          agentId,
          agentName,
          color,
        }),
        perTestTimeoutMs,
        tc.code
      )
        .then((res) => finalize(tc, res))
        .catch((err) =>
          finalize(tc, {
            status: opts.signal.aborted ? "blocked" : "fail",
            actual:
              err instanceof Error ? err.message : "Unhandled sub-agent error",
            severity: opts.signal.aborted ? undefined : "high",
            evidenceIds: [],
            durationMs: Date.now() - startedAt,
          })
        )
        .finally(() => {
          inFlightPromises.delete(tc.code);
        });

      inFlightPromises.set(tc.code, job);
      progressed = true;
    }

    if (inFlightPromises.size > 0) {
      await Promise.race(inFlightPromises.values());
    } else if (!progressed && remaining.size > 0) {
      // Safety net against any unexpected deadlock
      for (const tc of Array.from(remaining.values())) {
        finalize(tc, {
          status: "blocked",
          actual: "Blocked: unresolved prerequisite dependencies.",
          evidenceIds: [],
          durationMs: 0,
        });
      }
      break;
    }
  }

  await Promise.allSettled(inFlightPromises.values());

  let passed = 0;
  let partial = 0;
  let failed = 0;
  let blocked = 0;
  for (const s of statusByCode.values()) {
    if (s === "pass") passed += 1;
    else if (s === "partial") partial += 1;
    else if (s === "fail") failed += 1;
    else if (s === "blocked") blocked += 1;
  }

  return {
    total: opts.testCases.length,
    executed: passed + partial + failed + blocked,
    passed,
    partial,
    failed,
    blocked,
    results,
  };
}
