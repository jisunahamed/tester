import type { AuditConfig, RunAnalysis } from "@torve-qa/shared";
import { createDefaultAgentRegistry, type SubAgentRegistry } from "../agents";
import type { HybridBrowserPool } from "../browser/pool";
import type { DbContext } from "../db/client";
import { EvidenceStore } from "../evidence/store";
import type { TorveModelRouter } from "../llm/router";
import {
  buildRequirementTraceability,
  calculateScoreBreakdown,
  correlateRootCauses,
  reverifyFailedCases,
} from "../scoring";
import type { WsHub } from "../ws/hub";
import { runDagSchedule, type DagRunSummary } from "./dag-scheduler";
import type { RunController } from "./run-controller";

export interface AuditRunnerDeps {
  db: DbContext;
  browserPool: HybridBrowserPool;
  evidenceStore: EvidenceStore;
  hub: WsHub;
  runController: RunController;
  registry?: SubAgentRegistry;
}

export interface RunAuditOptions {
  runId: string;
  router: TorveModelRouter;
  configOverride?: AuditConfig;
  perTestTimeoutMs?: number;
  enableFlakeRetry?: boolean;
}

export interface AuditRunnerResult extends DagRunSummary {
  analysis: RunAnalysis;
}

export class AuditRunner {
  private readonly registry: SubAgentRegistry;

  constructor(private readonly deps: AuditRunnerDeps) {
    this.registry = deps.registry ?? createDefaultAgentRegistry();
  }

  async run(opts: RunAuditOptions): Promise<AuditRunnerResult> {
    const { db, browserPool, evidenceStore, hub, runController } = this.deps;
    const run = db.getRun(opts.runId);
    if (!run) {
      throw new Error(`Run not found: ${opts.runId}`);
    }
    const testCases = db.listTestCases(opts.runId);

    const parsedConfig = (() => {
      if (opts.configOverride) return opts.configOverride;
      try {
        const raw = run.config_json ? JSON.parse(run.config_json) : {};
        return {
          projectName: run.project_name,
          targetType: run.target_type,
          targetUrl: run.target_url ?? undefined,
          repoPath: run.repo_path ?? undefined,
          executionMode: run.execution_mode,
          modelPreset: run.model_preset,
          maxParallelAgents: raw.maxParallelAgents ?? 6,
          credentials: Array.isArray(raw.credentials) ? raw.credentials : [],
        } as AuditConfig;
      } catch {
        return {
          projectName: run.project_name,
          targetType: run.target_type,
          targetUrl: run.target_url ?? undefined,
          repoPath: run.repo_path ?? undefined,
          executionMode: run.execution_mode,
          modelPreset: run.model_preset,
          maxParallelAgents: 6,
          credentials: [],
        } as AuditConfig;
      }
    })();

    const signal = runController.start(opts.runId);
    const startedAt = new Date().toISOString();
    db.db
      .prepare("UPDATE runs SET status = 'running', started_at = ? WHERE id = ?")
      .run(startedAt, opts.runId);

    let summary: DagRunSummary;
    let finalStatus: "completed" | "aborted" | "failed" = "completed";
    let analysis!: RunAnalysis;

    try {
      summary = await runDagSchedule({
        runId: opts.runId,
        config: parsedConfig,
        testCases,
        registry: this.registry,
        router: opts.router,
        browserPool,
        evidenceStore,
        hub,
        db,
        runController,
        signal,
        perTestTimeoutMs: opts.perTestTimeoutMs,
      });

      if (!signal.aborted) {
        db.db
          .prepare("UPDATE runs SET status = 'verifying' WHERE id = ?")
          .run(opts.runId);
        hub.broadcast({
          type: "run:status",
          timestamp: new Date().toISOString(),
          payload: {
            runId: opts.runId,
            status: "verifying",
            message: "Re-verifying critical/high failures and computing score...",
          },
        });

        if (opts.enableFlakeRetry !== false) {
          const currentCases = db.listTestCases(opts.runId);
          await reverifyFailedCases({
            runId: opts.runId,
            config: parsedConfig,
            testCases: currentCases,
            registry: this.registry,
            router: opts.router,
            browserPool,
            evidenceStore,
            hub,
            db,
            runController,
            signal,
            maxRetries: 1,
          });
        }
      }

      finalStatus = signal.aborted ? "aborted" : "completed";
    } catch (err) {
      finalStatus = signal.aborted ? "aborted" : "failed";
      throw err;
    } finally {
      await browserPool.closeAll().catch(() => {});

      const latestCases = db.listTestCases(opts.runId);
      const evidenceList = evidenceStore.listByRun(opts.runId);
      const scoreBreakdown = calculateScoreBreakdown(latestCases, evidenceList);
      const traceability = buildRequirementTraceability([], latestCases);

      analysis = await correlateRootCauses({
        runId: opts.runId,
        config: parsedConfig,
        testCases: latestCases,
        evidenceList,
        scoreBreakdown,
        traceability,
        router: signal.aborted ? undefined : opts.router,
        signal,
      });

      db.saveRunAnalysis(analysis);

      const finishedAt = new Date().toISOString();
      db.db
        .prepare(
          `UPDATE runs
           SET status = ?, score = ?, release_gate = ?, finished_at = ?
           WHERE id = ?`
        )
        .run(
          finalStatus,
          scoreBreakdown.finalScore,
          scoreBreakdown.releaseGate,
          finishedAt,
          opts.runId
        );

      hub.broadcast({
        type: "score:updated",
        timestamp: finishedAt,
        payload: {
          runId: opts.runId,
          score: scoreBreakdown.finalScore,
          rawScore: scoreBreakdown.rawScore,
          releaseGate: scoreBreakdown.releaseGate,
          executed:
            scoreBreakdown.totals.passed +
            scoreBreakdown.totals.partial +
            scoreBreakdown.totals.failed +
            scoreBreakdown.totals.blocked,
          total: scoreBreakdown.totals.total,
          passed: scoreBreakdown.totals.passed,
          failed: scoreBreakdown.totals.failed,
          blocked: scoreBreakdown.totals.blocked,
          criticalBlockerCount: scoreBreakdown.criticalBlockers.length,
        },
      });

      runController.complete(opts.runId, finalStatus);
    }

    return {
      ...summary,
      passed: analysis.scoreBreakdown.totals.passed,
      partial: analysis.scoreBreakdown.totals.partial,
      failed: analysis.scoreBreakdown.totals.failed,
      blocked: analysis.scoreBreakdown.totals.blocked,
      analysis,
    };
  }
}
