import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AuditConfig, WsEvent } from "@torve-qa/shared";
import { HybridBrowserPool } from "../../browser/pool";
import { getDb } from "../../db/client";
import { EvidenceStore } from "../../evidence/store";
import { TorveCatalog } from "../../llm/torve-catalog";
import { TorveModelRouter } from "../../llm/router";
import type { LLMRequest, LLMResponse, LLMTransport } from "../../llm/transport";
import { WsHub } from "../../ws/hub";
import { AuditRunner } from "../audit-runner";
import { RunController } from "../run-controller";

const SECRET_PASSWORD = "SuperSecretPassword_999!";

function createFixtureServer() {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/api/login" && req.method === "POST") {
        return req.json().then((body: any) => {
          if (body.email === "alice@test.com" && body.password === SECRET_PASSWORD) {
            return new Response(JSON.stringify({ ok: true }), {
              status: 200,
              headers: {
                "Content-Type": "application/json",
                "Set-Cookie": "sess=ok; Path=/; HttpOnly",
              },
            });
          }
          return new Response(JSON.stringify({ error: "Invalid credentials" }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          });
        });
      }

      if (url.pathname === "/dashboard") {
        return new Response(
          `<!doctype html><html><head><title>Dashboard</title></head>
          <body style="margin:0;padding:16px;font-family:sans-serif;">
            <h1>Dashboard</h1>
            <img src="/missing.png" alt="Broken logo" />
            <div style="width: 900px; height: 40px; background: #334155;">Wide overflowing block</div>
          </body></html>`,
          { headers: { "Content-Type": "text/html" } }
        );
      }

      return new Response(
        `<!doctype html><html><head><title>Login</title></head>
        <body style="padding:20px;font-family:sans-serif;">
          <h1>Login</h1>
          <form id="f">
            <input type="email" name="email" placeholder="Email" />
            <input type="password" name="password" placeholder="Password" />
            <button type="submit">Sign in</button>
            <div id="err"></div>
          </form>
          <script>
            document.getElementById('f').addEventListener('submit', async (e) => {
              e.preventDefault();
              const email = document.querySelector('[name=email]').value;
              const password = document.querySelector('[name=password]').value;
              const r = await fetch('/api/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email, password })
              });
              if (r.ok) location.href = '/dashboard';
              else document.getElementById('err').textContent = 'Invalid credentials';
            });
          </script>
        </body></html>`,
        { headers: { "Content-Type": "text/html" } }
      );
    },
  });
}

function makeUsage() {
  return { promptTokens: 50, completionTokens: 25, cachedTokens: 0, totalTokens: 75 };
}

describe("AuditRunner + DagScheduler + Live Sub-Agents E2E", () => {
  let fixture: ReturnType<typeof createFixtureServer>;
  let baseUrl = "";
  let workDir = "";
  let repoDir = "";

  beforeAll(() => {
    fixture = createFixtureServer();
    baseUrl = `http://127.0.0.1:${fixture.port}`;
    workDir = mkdtempSync(join(tmpdir(), "torve-qa-step6-"));
    repoDir = join(workDir, "repo");
    mkdirSync(join(repoDir, "app", "login"), { recursive: true });
    writeFileSync(
      join(repoDir, "app", "login", "page.tsx"),
      "export default function LoginPage() { return <form>Sign in</form>; }\n"
    );
  });

  afterAll(() => {
    fixture.stop(true);
    try {
      rmSync(workDir, { recursive: true, force: true });
    } catch {
      // ignore Windows SQLite WAL handle timing
    }
  });

  test("executes DAG waves, enforces credential masking, detects UI defects, blocks failed prerequisites, and saves proof artifacts", async () => {
    const db = getDb(join(workDir, "audit.sqlite"));
    const catalog = new TorveCatalog(db);
    const hub = new WsHub();
    const browserPool = new HybridBrowserPool(hub);
    const evidenceStore = new EvidenceStore(db);
    const runController = new RunController(hub);

    const events: WsEvent[] = [];
    hub.add({
      send(raw: string) {
        try {
          events.push(JSON.parse(raw) as WsEvent);
        } catch {}
      },
      close() {},
    } as any);

    const timestamps: Record<string, { start?: number; end?: number }> = {};

    const stepCounters = new Map<string, number>();
    const transport: LLMTransport = {
      async generate(req: LLMRequest): Promise<LLMResponse> {
        const userText = req.messages
          .map((m) => {
            if (m.role === "tool") return "";
            if (typeof m.content === "string") return m.content;
            return m.content
              .map((p) => (p.type === "text" ? p.text : "[image]"))
              .join(" ");
          })
          .join("\n");

        const codeMatch = userText.match(/Test Case:\s*(TC_[A-Z0-9_]+)/);
        const code = codeMatch?.[1] ?? "UNKNOWN";
        const n = (stepCounters.get(code) ?? 0) + 1;
        stepCounters.set(code, n);

        if (!timestamps[code]) timestamps[code] = { start: Date.now() };

        // UI Inspector (structured schema call)
        if (code === "TC_UI_01") {
          return {
            text: "{}",
            toolCalls: [],
            object: {
              status: "pass", // Intentionally try to hand-wave -> gatekeeper MUST force fail!
              actual: "Looks fine visually",
              issues: [],
            },
            usage: makeUsage(),
            latencyMs: 5,
            modelId: req.modelId,
          };
        }

        // Requirements Auditor
        if (code === "TC_REQ_01") {
          if (n === 1) {
            return {
              text: "Listing repo",
              toolCalls: [
                {
                  toolCallId: "req-1",
                  toolName: "repo_read_file",
                  args: { relativePath: "app/login/page.tsx" },
                },
              ],
              usage: makeUsage(),
              latencyMs: 5,
              modelId: req.modelId,
            };
          }
          timestamps[code].end = Date.now();
          return {
            text: "Done",
            toolCalls: [
              {
                toolCallId: "req-2",
                toolName: "submit_audit_verdict",
                args: {
                  status: "pass",
                  actual: "LoginPage found and renders Sign in form.",
                  citedFiles: [
                    { path: "app/login/page.tsx", lines: "1-1", note: "LoginPage" },
                  ],
                },
              },
            ],
            usage: makeUsage(),
            latencyMs: 5,
            modelId: req.modelId,
          };
        }

        // TC_AUTH_01: valid login with browser_fill_credential
        if (code === "TC_AUTH_01") {
          if (n === 1) {
            return {
              text: "nav",
              toolCalls: [
                { toolCallId: "a1", toolName: "browser_navigate", args: { url: `${baseUrl}/login` } },
              ],
              usage: makeUsage(),
              latencyMs: 5,
              modelId: req.modelId,
            };
          }
          if (n === 2) {
            return {
              text: "snap",
              toolCalls: [{ toolCallId: "a2", toolName: "browser_snapshot", args: {} }],
              usage: makeUsage(),
              latencyMs: 5,
              modelId: req.modelId,
            };
          }
          if (n === 3) {
            return {
              text: "fill email",
              toolCalls: [
                {
                  toolCallId: "a3",
                  toolName: "browser_fill_credential",
                  args: { index: 1, role: "user_a", field: "email" },
                },
              ],
              usage: makeUsage(),
              latencyMs: 5,
              modelId: req.modelId,
            };
          }
          if (n === 4) {
            return {
              text: "fill pass",
              toolCalls: [
                {
                  toolCallId: "a4",
                  toolName: "browser_fill_credential",
                  args: { index: 2, role: "user_a", field: "password" },
                },
              ],
              usage: makeUsage(),
              latencyMs: 5,
              modelId: req.modelId,
            };
          }
          if (n === 5) {
            return {
              text: "click submit",
              toolCalls: [{ toolCallId: "a5", toolName: "browser_click", args: { index: 3 } }],
              usage: makeUsage(),
              latencyMs: 5,
              modelId: req.modelId,
            };
          }
          timestamps[code].end = Date.now();
          return {
            text: "verdict",
            toolCalls: [
              {
                toolCallId: "a6",
                toolName: "submit_test_verdict",
                args: { status: "pass", actual: "Logged in and reached /dashboard." },
              },
            ],
            usage: makeUsage(),
            latencyMs: 5,
            modelId: req.modelId,
          };
        }

        // TC_AUTH_02: negative auth test
        if (code === "TC_AUTH_02") {
          if (n === 1) {
            return {
              text: "nav",
              toolCalls: [
                { toolCallId: "n1", toolName: "browser_navigate", args: { url: `${baseUrl}/login` } },
              ],
              usage: makeUsage(),
              latencyMs: 5,
              modelId: req.modelId,
            };
          }
          if (n === 2) {
            return {
              text: "type bad",
              toolCalls: [
                { toolCallId: "n2", toolName: "browser_type", args: { index: 1, text: "bad@test.com" } },
                { toolCallId: "n3", toolName: "browser_type", args: { index: 2, text: "wrong" } },
                { toolCallId: "n4", toolName: "browser_click", args: { index: 3 } },
              ],
              usage: makeUsage(),
              latencyMs: 5,
              modelId: req.modelId,
            };
          }
          return {
            text: "verdict",
            toolCalls: [
              {
                toolCallId: "n5",
                toolName: "submit_test_verdict",
                args: { status: "pass", actual: "Invalid credentials message displayed." },
              },
            ],
            usage: makeUsage(),
            latencyMs: 5,
            modelId: req.modelId,
          };
        }

        // TC_DASH_01: dependsOn TC_AUTH_01
        if (code === "TC_DASH_01") {
          return {
            text: "verdict",
            toolCalls: [
              {
                toolCallId: "d1",
                toolName: "submit_test_verdict",
                args: { status: "pass", actual: "Dashboard verified after auth prerequisite." },
              },
            ],
            usage: makeUsage(),
            latencyMs: 5,
            modelId: req.modelId,
          };
        }

        // TC_FAIL_ROOT: fails intentionally to block child
        if (code === "TC_FAIL_ROOT") {
          return {
            text: "verdict",
            toolCalls: [
              {
                toolCallId: "f1",
                toolName: "submit_test_verdict",
                args: {
                  status: "fail",
                  actual: "Intentional prerequisite failure.",
                  severity: "high",
                },
              },
            ],
            usage: makeUsage(),
            latencyMs: 5,
            modelId: req.modelId,
          };
        }

        throw new Error(`Unexpected LLM call for test case ${code}`);
      },
    };

    const router = new TorveModelRouter({ db, catalog, transport, hub });
    const runId = "run_step6_e2e";
    const config: AuditConfig = {
      projectName: "Step 6 Fixture",
      targetType: "web",
      targetUrl: baseUrl,
      repoPath: repoDir,
      executionMode: "full",
      modelPreset: "balanced",
      maxParallelAgents: 4,
      credentials: [
        { role: "user_a", email: "alice@test.com", password: SECRET_PASSWORD },
      ],
    };

    db.db
      .prepare(
        `INSERT INTO runs (id, project_name, target_type, target_url, repo_path, execution_mode, model_preset, status, total_cost_usd, config_json, started_at)
         VALUES (?, ?, 'web', ?, ?, 'full', 'balanced', 'idle', 0, ?, ?)`
      )
      .run(
        runId,
        config.projectName,
        baseUrl,
        repoDir,
        JSON.stringify(config),
        new Date().toISOString()
      );

    const insertTc = db.db.prepare(
      `INSERT INTO test_cases (id, run_id, code, category, title, agent_type, priority, steps_json, expected, status, depends_on_json, requirement_ids_json, requires_destructive, target_route)
       VALUES (?, ?, ?, ?, ?, ?, ?, '["Run test"]', 'Passes', 'pending', ?, '[]', 0, ?)`
    );

    insertTc.run("tc1", runId, "TC_REQ_01", "requirement", "Verify login page exists", "requirements_auditor", "p0", "[]", "app/login/page.tsx");
    insertTc.run("tc2", runId, "TC_AUTH_01", "functional", "Valid login", "browser_functional", "p0", "[]", "/login");
    insertTc.run("tc3", runId, "TC_AUTH_02", "negative", "Invalid login", "browser_functional", "p1", "[]", "/login");
    insertTc.run("tc4", runId, "TC_DASH_01", "functional", "Dashboard post-auth", "browser_functional", "p1", '["TC_AUTH_01"]', "/dashboard");
    insertTc.run("tc5", runId, "TC_UI_01", "ui", "UI Desktop + Mobile check", "ui_inspector", "p1", "[]", "/dashboard");
    insertTc.run("tc6", runId, "TC_FAIL_ROOT", "functional", "Root failure", "browser_functional", "p2", "[]", "/login");
    insertTc.run("tc7", runId, "TC_BLOCKED_CHILD", "functional", "Child blocked", "browser_functional", "p2", '["TC_FAIL_ROOT"]', "/dashboard");

    try {
      const runner = new AuditRunner({
        db,
        browserPool,
        evidenceStore,
        hub,
        runController,
      });

      const summary = await runner.run({ runId, router, configOverride: config });

      expect(summary.total).toBe(7);
      expect(browserPool.listSessions().length).toBe(0);

      const cases = new Map(db.listTestCases(runId).map((t) => [t.code, t]));

      expect(cases.get("TC_REQ_01")?.status).toBe("pass");
      expect(cases.get("TC_AUTH_01")?.status).toBe("pass");
      expect(cases.get("TC_AUTH_02")?.status).toBe("pass");
      expect(cases.get("TC_DASH_01")?.status).toBe("pass");

      // DAG ordering: TC_DASH_01 started strictly after TC_AUTH_01 finished
      expect(timestamps["TC_DASH_01"].start!).toBeGreaterThanOrEqual(
        timestamps["TC_AUTH_01"].end!
      );

      // UI Inspector gatekeeper forced FAIL due to broken image + mobile horizontal overflow
      const uiCase = cases.get("TC_UI_01")!;
      expect(uiCase.status).toBe("fail");
      expect(uiCase.actual).toContain("broken image");
      expect(uiCase.actual).toContain("horizontal overflow");

      // Prerequisite failure -> dependent automatically blocked without running LLM
      expect(cases.get("TC_FAIL_ROOT")?.status).toBe("fail");
      expect(cases.get("TC_BLOCKED_CHILD")?.status).toBe("blocked");
      expect(cases.get("TC_BLOCKED_CHILD")?.actual).toContain("TC_FAIL_ROOT");
      expect(stepCounters.has("TC_BLOCKED_CHILD")).toBe(false);

      // Credential masking: raw password MUST NEVER appear in agent_events or WS events
      const agentEventsRaw = JSON.stringify(
        db.db.query("SELECT payload_json FROM agent_events WHERE run_id = ?").all(runId)
      );
      expect(agentEventsRaw).not.toContain(SECRET_PASSWORD);
      expect(JSON.stringify(events)).not.toContain(SECRET_PASSWORD);

      // Evidence artifacts exist in SQLite and on disk
      const evidence = evidenceStore.listByRun(runId);
      expect(evidence.length).toBeGreaterThanOrEqual(5);
      for (const ev of evidence) {
        expect(existsSync(ev.file_path)).toBe(true);
      }

      // WS events included testcase:updated and run:status
      expect(events.some((e) => e.type === "testcase:updated")).toBe(true);
      expect(events.some((e) => e.type === "run:status")).toBe(true);

      console.log(
        `[AuditRunner E2E] total=${summary.total}, pass=${summary.passed}, fail=${summary.failed}, blocked=${summary.blocked}, evidence=${evidence.length}, screenshots=${evidence.filter((e) => e.type === "screenshot").length}`
      );
    } finally {
      await browserPool.closeAll().catch(() => {});
      db.close();
    }
  }, 60_000);
});
