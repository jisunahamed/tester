import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AuditConfig, TestCaseRecord } from "@torve-qa/shared";
import { FunctionalBrowserAgent } from "../../agents/functional-browser";
import { HybridBrowserPool } from "../../browser/pool";
import { getDb } from "../../db/client";
import { EvidenceStore } from "../../evidence/store";
import { TorveCatalog } from "../../llm/torve-catalog";
import { TorveModelRouter } from "../../llm/router";
import type { LLMRequest, LLMResponse, LLMTransport } from "../../llm/transport";
import { parseTraceSummary } from "../../reports/trace-inspector";
import { RunController } from "../../runner/run-controller";
import { WsHub } from "../../ws/hub";
import { ActionCacheService } from "../action-cache";

type AppMode = "v1" | "v2_mutated" | "v3_broken_500";

function makeUsage() {
  return { promptTokens: 40, completionTokens: 20, cachedTokens: 0, totalTokens: 60 };
}

function makeTc(id: string): TestCaseRecord {
  return {
    id,
    run_id: "run_step13",
    code: "TC_CACHE_LOGIN",
    category: "functional",
    title: "Login flow with action cache",
    agent_type: "browser_functional",
    priority: "p0",
    steps_json: '["Login and reach dashboard"]',
    expected: "Reaches /dashboard",
    actual: null,
    status: "pending",
    severity: null,
    duration_ms: null,
    depends_on_json: "[]",
    requirement_ids_json: "[]",
    requires_destructive: 0,
    target_route: "/login",
  };
}

describe("Step 13: Self-Healing Action Cache (0-Token Replay) & Native Trace Inspector", () => {
  let mode: AppMode = "v1";
  let fixture: ReturnType<typeof Bun.serve>;
  let baseUrl = "";
  let workDir = "";

  beforeAll(() => {
    workDir = mkdtempSync(join(tmpdir(), "torve-qa-step13-"));
    fixture = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url);

        if (url.pathname === "/api/login" && req.method === "POST") {
          if (mode === "v3_broken_500") {
            return new Response(JSON.stringify({ error: "Server crash 500" }), {
              status: 500,
              headers: { "Content-Type": "application/json" },
            });
          }
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: {
              "Content-Type": "application/json",
              "Set-Cookie": "auth=1; Path=/",
            },
          });
        }

        if (url.pathname === "/dashboard") {
          return new Response(
            `<!doctype html><html><head><title>Dashboard</title></head><body><h1>Welcome Back</h1></body></html>`,
            { headers: { "Content-Type": "text/html" } }
          );
        }

        const btnMarkup =
          mode === "v2_mutated"
            ? `<button id="submit-cta-v2" class="brand-new-style" type="submit">Sign in</button>`
            : `<button id="btn-login" class="v1-btn" type="submit">Sign in</button>`;

        return new Response(
          `<!doctype html><html><head><title>Login</title></head>
          <body style="padding:20px;font-family:sans-serif;">
            <form id="f">
              <input id="email" type="email" name="email" placeholder="Email" />
              <input id="password" type="password" name="password" placeholder="Password" />
              ${btnMarkup}
            </form>
            <script>
              document.getElementById('f').addEventListener('submit', async (e) => {
                e.preventDefault();
                const r = await fetch('/api/login', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    email: document.getElementById('email').value,
                    password: document.getElementById('password').value
                  })
                });
                if (r.ok) location.href = '/dashboard';
              });
            </script>
          </body></html>`,
          { headers: { "Content-Type": "text/html" } }
        );
      },
    });
    baseUrl = `http://127.0.0.1:${fixture.port}`;
  });

  afterAll(() => {
    fixture.stop(true);
    try {
      rmSync(workDir, { recursive: true, force: true });
    } catch {}
  });

  test("Cold LLM run -> Warm 0-Token Replay -> Self-Healing v2 -> Non-Masking v3 500 -> Native Trace Zip Parser", async () => {
    const db = getDb(join(workDir, "cache.sqlite"));
    const hub = new WsHub();
    const browserPool = new HybridBrowserPool(hub);
    const evidenceStore = new EvidenceStore(db);
    const runController = new RunController(hub);
    const catalog = new TorveCatalog(db);
    const cacheService = new ActionCacheService(db);

    db.db
      .prepare(
        `INSERT INTO runs (id, project_name, target_type, target_url, execution_mode, model_preset, status, total_cost_usd, started_at)
         VALUES ('run_step13', 'Cache Test App', 'web', ?, 'full', 'eco', 'running', 0, ?)`
      )
      .run(baseUrl, new Date().toISOString());

    const insTc = db.db.prepare(
      `INSERT INTO test_cases (id, run_id, code, category, title, agent_type, priority, steps_json, expected, status, target_route)
       VALUES (?, 'run_step13', 'TC_CACHE_LOGIN', 'functional', 'Login flow', 'browser_functional', 'p0', '[]', 'Reaches /dashboard', 'pending', '/login')`
    );

    const config: AuditConfig = {
      projectName: "Cache Test App",
      targetType: "web",
      targetUrl: baseUrl,
      executionMode: "full",
      modelPreset: "eco",
      maxParallelAgents: 1,
      enableActionCache: true,
      traceRecordingMode: "always",
      credentials: [],
    };

    const agent = new FunctionalBrowserAgent();

    // Strict exploding transport for 0-token replay verification
    let strictLlmCalled = false;
    const explodingTransport: LLMTransport = {
      async generate() {
        strictLlmCalled = true;
        throw new Error("LLM MUST NOT BE CALLED on warm 0-token replay!");
      },
    };

    try {
      // === RUN 1: Cold LLM run on v1 ===
      mode = "v1";
      insTc.run("tc_run1");
      let step = 0;
      const coldTransport: LLMTransport = {
        async generate(req: LLMRequest): Promise<LLMResponse> {
          step += 1;
          if (step === 1) {
            return {
              text: "nav",
              toolCalls: [{ toolCallId: "1", toolName: "browser_navigate", args: { url: `${baseUrl}/login` } }],
              usage: makeUsage(),
              latencyMs: 3,
              modelId: req.modelId,
            };
          }
          if (step === 2) {
            return {
              text: "snap",
              toolCalls: [{ toolCallId: "2", toolName: "browser_snapshot", args: {} }],
              usage: makeUsage(),
              latencyMs: 3,
              modelId: req.modelId,
            };
          }
          if (step === 3) {
            return {
              text: "type email",
              toolCalls: [{ toolCallId: "3", toolName: "browser_type", args: { index: 1, text: "a@b.com" } }],
              usage: makeUsage(),
              latencyMs: 3,
              modelId: req.modelId,
            };
          }
          if (step === 4) {
            return {
              text: "type pass",
              toolCalls: [{ toolCallId: "4", toolName: "browser_type", args: { index: 2, text: "pw123" } }],
              usage: makeUsage(),
              latencyMs: 3,
              modelId: req.modelId,
            };
          }
          if (step === 5) {
            return {
              text: "click login",
              toolCalls: [{ toolCallId: "5", toolName: "browser_click", args: { index: 3 } }],
              usage: makeUsage(),
              latencyMs: 3,
              modelId: req.modelId,
            };
          }
          if (step === 6) {
            return {
              text: "verdict",
              toolCalls: [{ toolCallId: "6", toolName: "submit_test_verdict", args: { status: "pass", actual: "Reached /dashboard" } }],
              usage: makeUsage(),
              latencyMs: 3,
              modelId: req.modelId,
            };
          }
          return { text: "Done", toolCalls: [], usage: makeUsage(), latencyMs: 3, modelId: req.modelId };
        },
      };

      const res1 = await agent.execute({
        runId: "run_step13",
        config,
        testCase: makeTc("tc_run1"),
        router: new TorveModelRouter({ db, catalog, transport: coldTransport, hub }),
        browserPool,
        evidenceStore,
        hub,
        db,
        runController,
        signal: new AbortController().signal,
        agentId: "ag_1",
        agentName: "Cold-Run",
        color: "#38BDF8",
      });

      expect(res1.status).toBe("pass");
      const statsAfterRun1 = cacheService.getStats();
      expect(statsAfterRun1.cachedFlows).toBe(1);
      expect(statsAfterRun1.totalActions).toBeGreaterThanOrEqual(3);

      // Verify native Playwright .zip trace was saved in Run 1
      const traceEv = evidenceStore
        .listByRun("run_step13")
        .find((e) => e.type === "playwright_trace" && e.test_case_id === "tc_run1")!;
      expect(traceEv).toBeDefined();
      expect(existsSync(traceEv.file_path)).toBe(true);

      const traceSummary = parseTraceSummary(traceEv.file_path, traceEv.id);
      expect(traceSummary.zipSizeBytes).toBeGreaterThan(0);
      expect(traceSummary.actions.length).toBeGreaterThan(0);
      expect(traceSummary.networkWaterfall.length).toBeGreaterThan(0);

      // === RUN 2: Warm 0-Token Replay on v1 ===
      mode = "v1";
      strictLlmCalled = false;
      insTc.run("tc_run2");
      const res2 = await agent.execute({
        runId: "run_step13",
        config,
        testCase: makeTc("tc_run2"),
        router: new TorveModelRouter({ db, catalog, transport: explodingTransport, hub }),
        browserPool,
        evidenceStore,
        hub,
        db,
        runController,
        signal: new AbortController().signal,
        agentId: "ag_2",
        agentName: "Warm-Run",
        color: "#34D399",
      });

      expect(strictLlmCalled).toBe(false);
      expect(res2.status).toBe("pass");
      const tc2Row = db.listTestCases("run_step13").find((t) => t.id === "tc_run2")!;
      expect(tc2Row.cache_hit).toBe(1);
      expect(tc2Row.healed_count).toBe(0);

      // === RUN 3: Zero-Token Self-Healing on v2_mutated (#btn-login -> #submit-cta-v2) ===
      mode = "v2_mutated";
      strictLlmCalled = false;
      insTc.run("tc_run3");
      const res3 = await agent.execute({
        runId: "run_step13",
        config,
        testCase: makeTc("tc_run3"),
        router: new TorveModelRouter({ db, catalog, transport: explodingTransport, hub }),
        browserPool,
        evidenceStore,
        hub,
        db,
        runController,
        signal: new AbortController().signal,
        agentId: "ag_3",
        agentName: "Heal-Run",
        color: "#FACC15",
      });

      expect(strictLlmCalled).toBe(false);
      expect(res3.status).toBe("pass");
      const tc3Row = db.listTestCases("run_step13").find((t) => t.id === "tc_run3")!;
      expect(tc3Row.cache_hit).toBe(1);
      expect(tc3Row.healed_count).toBeGreaterThanOrEqual(1);
      const statsAfterRun3 = cacheService.getStats();
      expect(statsAfterRun3.totalHeals).toBeGreaterThanOrEqual(1);

      // === RUN 4: Bug Safety — v3_broken_500 MUST NOT falsely pass ===
      mode = "v3_broken_500";
      strictLlmCalled = false;
      insTc.run("tc_run4");
      let handedOffToLlm = false;
      const failDetectTransport: LLMTransport = {
        async generate(req: LLMRequest): Promise<LLMResponse> {
          handedOffToLlm = true;
          return {
            text: "fail",
            toolCalls: [
              {
                toolCallId: "f1",
                toolName: "submit_test_verdict",
                args: { status: "fail", actual: "Login returned HTTP 500 regression", severity: "critical" },
              },
            ],
            usage: makeUsage(),
            latencyMs: 3,
            modelId: req.modelId,
          };
        },
      };

      const res4 = await agent.execute({
        runId: "run_step13",
        config,
        testCase: makeTc("tc_run4"),
        router: new TorveModelRouter({ db, catalog, transport: failDetectTransport, hub }),
        browserPool,
        evidenceStore,
        hub,
        db,
        runController,
        signal: new AbortController().signal,
        agentId: "ag_4",
        agentName: "Bug-Run",
        color: "#F43F5E",
      });

      expect(handedOffToLlm).toBe(true);
      expect(res4.status).toBe("fail");

      console.log(
        `[Step 13 E2E] run2=0-LLM-PASS, run3_healed=${tc3Row.healed_count}, run4_blocked_500=${res4.status}, traceZipBytes=${traceSummary.zipSizeBytes}, traceActions=${traceSummary.actions.length}, traceNet=${traceSummary.networkWaterfall.length}`
      );
    } finally {
      await browserPool.closeAll().catch(() => {});
      db.close();
    }
  }, 60_000);
});
