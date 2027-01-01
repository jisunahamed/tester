import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AuditConfig, TestCaseRecord } from "@torve-qa/shared";
import { SubAgentRegistry } from "../../agents/registry";
import { HybridBrowserPool } from "../../browser/pool";
import { getDb } from "../../db/client";
import { EvidenceStore } from "../../evidence/store";
import { TorveCatalog } from "../../llm/torve-catalog";
import { TorveModelRouter } from "../../llm/router";
import type { LLMRequest, LLMResponse, LLMTransport } from "../../llm/transport";
import { AuditRunner } from "../../runner/audit-runner";
import { RunController } from "../../runner/run-controller";
import { createCoreServer } from "../../server";
import { WsHub } from "../../ws/hub";
import {
  calculateScoreBreakdown,
  correlateRootCauses,
  preClusterDefects,
  reverifyFailedCases,
} from "../index";

function makeCase(overrides: Partial<TestCaseRecord> & { code: string; category: string }): TestCaseRecord {
  return {
    id: `id_${overrides.code}`,
    run_id: "run_score",
    agent_type: "browser_functional",
    title: `Case ${overrides.code}`,
    priority: "p1",
    steps_json: "[]",
    expected: "Passes",
    actual: "OK",
    status: "pass",
    severity: null,
    duration_ms: 100,
    depends_on_json: "[]",
    requirement_ids_json: "[]",
    requires_destructive: 0,
    target_route: null,
    is_flaky: 0,
    retry_count: 0,
    verified_fail: 0,
    ...overrides,
  };
}

describe("Step 8: Deterministic Scoring, Blocker Gate, Flake Retry & Correlator", () => {
  test("computes exact weighted 100-mark score across all 6 buckets", () => {
    const cases: TestCaseRecord[] = [
      // requirement (25): 1 pass, 1 partial => 0.75 * 25 = 18.75
      makeCase({ code: "TC_R1", category: "requirement", status: "pass" }),
      makeCase({ code: "TC_R2", category: "requirement", status: "partial" }),
      // functional (25): 2 pass, 0 fail => 25.00
      makeCase({ code: "TC_F1", category: "functional", status: "pass" }),
      makeCase({ code: "TC_F2", category: "negative", status: "pass" }),
      // db_rls (15): 1 pass => 15.00
      makeCase({ code: "TC_D1", category: "db_rls", status: "pass" }),
      // security (15): 1 pass => 15.00
      makeCase({ code: "TC_S1", category: "security", status: "pass" }),
      // stability/api (10): 1 fail (medium) => 0.00
      makeCase({ code: "TC_A1", category: "api", status: "fail", severity: "medium" }),
      // ui (10): 1 pass => 10.00
      makeCase({ code: "TC_U1", category: "ui", status: "pass" }),
    ];

    const breakdown = calculateScoreBreakdown(cases);
    // 18.75 + 25 + 15 + 15 + 0 + 10 = 83.75 => rounded 84, NEEDS_FIXES
    expect(breakdown.rawScore).toBe(83.75);
    expect(breakdown.finalScore).toBe(84);
    expect(breakdown.cappedByBlocker).toBe(false);
    expect(breakdown.releaseGate).toBe("NEEDS_FIXES");
    expect(breakdown.criticalBlockers.length).toBe(0);
  });

  test("proportionally redistributes weights when buckets are N/A (API + Security only => 100 READY)", () => {
    const cases: TestCaseRecord[] = [
      makeCase({ code: "TC_A1", category: "api", status: "pass" }),
      makeCase({ code: "TC_S1", category: "security", status: "pass" }),
    ];

    const breakdown = calculateScoreBreakdown(cases);
    const weightSum = breakdown.categories.reduce(
      (sum, c) => sum + c.effectiveWeight,
      0
    );
    expect(Math.round(weightSum)).toBe(100);
    expect(breakdown.categories.find((c) => c.key === "ui")?.applicable).toBe(false);
    expect(breakdown.rawScore).toBe(100);
    expect(breakdown.finalScore).toBe(100);
    expect(breakdown.releaseGate).toBe("READY");
  });

  test("Critical Blocker Release Gate caps high score (~88) at 60 and marks BLOCKED", () => {
    const cases: TestCaseRecord[] = [
      makeCase({ code: "TC_R1", category: "requirement", status: "pass" }), // 25
      makeCase({ code: "TC_F1", category: "functional", status: "pass" }), // 25
      makeCase({ code: "TC_D1", category: "db_rls", status: "fail", severity: "critical", actual: "RLS disabled on payments" }), // 0 (critical blocker!)
      makeCase({ code: "TC_S1", category: "security", status: "pass" }), // 15
      makeCase({ code: "TC_A1", category: "api", status: "pass" }), // 10
      makeCase({ code: "TC_U1", category: "ui", status: "pass" }), // 10
    ];

    const breakdown = calculateScoreBreakdown(cases);
    // 25 + 25 + 0 + 15 + 10 + 10 = 85 -> capped to 60!
    expect(breakdown.rawScore).toBe(85);
    expect(breakdown.cappedByBlocker).toBe(true);
    expect(breakdown.finalScore).toBe(60);
    expect(breakdown.releaseGate).toBe("BLOCKED");
    expect(breakdown.criticalBlockers.length).toBe(1);
    expect(breakdown.criticalBlockers[0].code).toBe("TC_D1");
  });

  test("Flake Re-Verifier flips transient failure to pass (isFlaky) and confirms real failure (verifiedFail)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "torve-qa-flake-"));
    const db = getDb(join(dir, "flake.sqlite"));
    const hub = new WsHub();
    const browserPool = new HybridBrowserPool(hub);
    const evidenceStore = new EvidenceStore(db);
    const runController = new RunController(hub);
    const catalog = new TorveCatalog(db);
    const router = new TorveModelRouter({
      db,
      catalog,
      transport: {
        async generate() {
          throw new Error("unused");
        },
      },
    });

    db.db
      .prepare(
        `INSERT INTO runs (id, project_name, target_type, execution_mode, model_preset, status, total_cost_usd, started_at)
         VALUES ('run_f', 'Flake Test', 'web', 'full', 'eco', 'verifying', 0, ?)`
      )
      .run(new Date().toISOString());

    const ins = db.db.prepare(
      `INSERT INTO test_cases (id, run_id, code, category, title, agent_type, priority, steps_json, expected, status, severity)
       VALUES (?, 'run_f', ?, 'db_rls', ?, 'db_rls', 'p0', '[]', 'Passes', 'fail', 'critical')`
    );
    ins.run("tc_flaky", "TC_FLAKY", "Transient fail");
    ins.run("tc_real", "TC_REAL", "Confirmed fail");

    const registry = new SubAgentRegistry();
    registry.register({
      agentType: "db_rls",
      async execute(ctx) {
        if (ctx.testCase.code === "TC_FLAKY") {
          return {
            status: "pass",
            actual: "Passed on retry",
            evidenceIds: [],
            durationMs: 10,
          };
        }
        return {
          status: "fail",
          severity: "critical",
          actual: "Still broken",
          evidenceIds: [],
          durationMs: 10,
        };
      },
    });

    const signal = runController.start("run_f");
    const config: AuditConfig = {
      projectName: "Flake Test",
      targetType: "web",
      executionMode: "full",
      modelPreset: "eco",
      maxParallelAgents: 2,
      credentials: [],
    };

    try {
      const summary = await reverifyFailedCases({
        runId: "run_f",
        config,
        testCases: db.listTestCases("run_f"),
        registry,
        router,
        browserPool,
        evidenceStore,
        hub,
        db,
        runController,
        signal,
        maxRetries: 1,
      });

      expect(summary.attempted).toBe(2);
      expect(summary.flakyRecovered).toBe(1);
      expect(summary.confirmedFails).toBe(1);

      const updated = new Map(db.listTestCases("run_f").map((t) => [t.code, t]));
      expect(updated.get("TC_FLAKY")?.status).toBe("pass");
      expect(updated.get("TC_FLAKY")?.is_flaky).toBe(1);
      expect(updated.get("TC_FLAKY")?.retry_count).toBe(1);
      expect(updated.get("TC_REAL")?.status).toBe("fail");
      expect(updated.get("TC_REAL")?.verified_fail).toBe(1);

      // Verify flaky pass is NOT counted as a critical blocker
      const breakdown = calculateScoreBreakdown(db.listTestCases("run_f"));
      expect(breakdown.criticalBlockers.map((b) => b.code)).toEqual(["TC_REAL"]);
      expect(breakdown.totals.flaky).toBe(1);
    } finally {
      db.close();
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {}
    }
  });

  test("Cross-Agent Root-Cause Correlator clusters /orders defects across 3 agents (LLM + offline fallback)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "torve-qa-corr-"));
    const db = getDb(join(dir, "corr.sqlite"));
    const catalog = new TorveCatalog(db);

    const cases: TestCaseRecord[] = [
      makeCase({
        code: "TC_UI_ORD",
        category: "functional",
        agent_type: "browser_functional",
        target_route: "/orders",
        status: "fail",
        severity: "high",
        actual: "Order checkout failed with error banner",
      }),
      makeCase({
        code: "TC_API_ORD",
        category: "api",
        agent_type: "api_fuzzer",
        target_route: "/api/orders",
        status: "fail",
        severity: "high",
        actual: "POST /api/orders returned HTTP 500",
      }),
      makeCase({
        code: "TC_RLS_ORD",
        category: "db_rls",
        agent_type: "db_rls",
        target_route: "orders",
        status: "fail",
        severity: "critical",
        actual: "RLS disabled on public.orders",
      }),
    ];

    const clusters = preClusterDefects(cases);
    expect(clusters.length).toBe(1);
    expect(clusters[0].agents.sort()).toEqual([
      "api_fuzzer",
      "browser_functional",
      "db_rls",
    ]);

    const breakdown = calculateScoreBreakdown(cases);
    const config: AuditConfig = {
      projectName: "Orders App",
      targetType: "web",
      executionMode: "full",
      modelPreset: "balanced",
      maxParallelAgents: 4,
      credentials: [],
    };

    try {
      // 1. Offline deterministic fallback
      const offline = await correlateRootCauses({
        runId: "run_corr",
        config,
        testCases: cases,
        evidenceList: [],
        scoreBreakdown: breakdown,
        traceability: [],
      });
      expect(offline.rootCauses.length).toBe(1);
      expect(offline.roadmap.p0.length).toBe(1);

      // 2. Mocked LLM synthesis
      const mockTransport: LLMTransport = {
        async generate(req: LLMRequest): Promise<LLMResponse> {
          return {
            text: "{}",
            toolCalls: [],
            object: {
              executiveSummary: "Orders stack blocked by RLS + API 500.",
              rootCauses: [
                {
                  id: "rc_orders",
                  title: "Orders service RLS & API 500 failure",
                  severity: "critical",
                  primaryCategory: "db_rls",
                  affectedTestCases: ["TC_UI_ORD", "TC_API_ORD", "TC_RLS_ORD"],
                  correlatedAgents: ["browser_functional", "api_fuzzer", "db_rls"],
                  rootCauseExplanation: "Unprotected table + unhandled POST error.",
                  suggestedFix: "Enable RLS on public.orders and add request validation.",
                  suspectedFiles: ["supabase/migrations/001.sql", "app/api/orders/route.ts"],
                },
              ],
              roadmap: {
                p0: [
                  {
                    priority: "P0",
                    title: "Enable RLS on orders",
                    reason: "Critical blocker",
                    linkedTestCases: ["TC_RLS_ORD"],
                    effortHint: "low",
                  },
                ],
                p1: [],
                p2: [],
              },
            },
            usage: { promptTokens: 100, completionTokens: 80, cachedTokens: 0, totalTokens: 180 },
            latencyMs: 5,
            modelId: req.modelId,
          };
        },
      };
      const router = new TorveModelRouter({ db, catalog, transport: mockTransport });
      const synthesized = await correlateRootCauses({
        runId: "run_corr",
        config,
        testCases: cases,
        evidenceList: [],
        scoreBreakdown: breakdown,
        traceability: [],
        router,
      });
      expect(synthesized.rootCauses[0].id).toBe("rc_orders");
      expect(synthesized.roadmap.p0[0].title).toBe("Enable RLS on orders");
    } finally {
      db.close();
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {}
    }
  });

  test("AuditRunner full lifecycle persists run_analysis and serves GET /api/runs/:id/analysis", async () => {
    const dir = mkdtempSync(join(tmpdir(), "torve-qa-life-"));
    const db = getDb(join(dir, "life.sqlite"));
    const srv = createCoreServer({ host: "127.0.0.1", port: 0, db });
    const runId = "run_lifecycle";

    db.db
      .prepare(
        `INSERT INTO runs (id, project_name, target_type, execution_mode, model_preset, status, total_cost_usd, started_at)
         VALUES (?, 'Lifecycle App', 'web', 'full', 'eco', 'idle', 0, ?)`
      )
      .run(runId, new Date().toISOString());
    db.db
      .prepare(
        `INSERT INTO test_cases (id, run_id, code, category, title, agent_type, priority, steps_json, expected, status)
         VALUES ('tc_lc_1', ?, 'TC_01', 'functional', 'Smoke check', 'browser_functional', 'p0', '[]', 'Passes', 'pending')`
      )
      .run(runId);

    const registry = new SubAgentRegistry();
    registry.register({
      agentType: "browser_functional",
      async execute() {
        return {
          status: "pass",
          actual: "Passed cleanly",
          evidenceIds: [],
          durationMs: 5,
        };
      },
    });

    const runner = new AuditRunner({
      db,
      browserPool: srv.browserPool,
      evidenceStore: srv.evidenceStore,
      hub: srv.hub,
      runController: srv.runController,
      registry,
    });

    const catalog = new TorveCatalog(db);
    const router = new TorveModelRouter({
      db,
      catalog,
      transport: {
        async generate() {
          throw new Error("Should not call LLM for 100% passing run");
        },
      },
    });

    try {
      const result = await runner.run({
        runId,
        router,
        enableFlakeRetry: true,
      });

      expect(result.analysis.scoreBreakdown.finalScore).toBe(100);
      expect(result.analysis.scoreBreakdown.releaseGate).toBe("READY");

      const apiRes = (await (
        await fetch(`http://${srv.host}:${srv.port}/api/runs/${runId}/analysis`)
      ).json()) as { ok: boolean; analysis: { scoreBreakdown: { finalScore: number; releaseGate: string } } };

      expect(apiRes.ok).toBe(true);
      expect(apiRes.analysis.scoreBreakdown.finalScore).toBe(100);
      expect(apiRes.analysis.scoreBreakdown.releaseGate).toBe("READY");
    } finally {
      srv.stop();
      db.close();
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {}
    }
  });
});
