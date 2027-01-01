import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AuditConfig, TestCaseRecord } from "@torve-qa/shared";
import { HybridBrowserPool } from "../../browser/pool";
import { getDb } from "../../db/client";
import { EvidenceStore } from "../../evidence/store";
import { TorveCatalog } from "../../llm/torve-catalog";
import { TorveModelRouter } from "../../llm/router";
import type { LLMTransport } from "../../llm/transport";
import { McpHostManager } from "../../mcp/host";
import { RunController } from "../../runner/run-controller";
import { WsHub } from "../../ws/hub";
import { ApiFuzzerAgent } from "../api-fuzzer";
import { analyzePgRlsRows, DbRlsAgent } from "../db-rls";
import { SecurityHygieneAgent } from "../security-hygiene";

const FAKE_STRIPE_KEY = ["sk", "live", "51TestFakeLeakKey1234567890abcdef"].join("_");
const FAKE_AWS_KEY = "AKIA" + "1234567890REAL99";

function createDefectiveServer() {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const url = new URL(req.url);

      if (url.pathname === "/api/orders" && req.method === "POST") {
        return req
          .json()
          .then((body: any) => {
            if (!body || Object.keys(body).length === 0) {
              return new Response(
                "Error: empty body\n    at Object.<anonymous> (/srv/app.ts:42:11)",
                { status: 500, headers: { "Content-Type": "text/plain" } }
              );
            }
            return new Response(JSON.stringify({ ok: true }), {
              headers: { "Content-Type": "application/json" },
            });
          })
          .catch(() => {
            return new Response(
              "SyntaxError: Unexpected token b in JSON\n    at Object.<anonymous> (/srv/app.ts:19:5)",
              { status: 500, headers: { "Content-Type": "text/plain" } }
            );
          });
      }

      if (url.pathname === "/api/admin/users") {
        return new Response(
          JSON.stringify({ users: [{ id: 1, email: "admin@secret.local" }] }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (url.pathname === "/assets/app.js") {
        return new Response(
          `window.APP_CONFIG = { stripeKey: "${FAKE_STRIPE_KEY}" };`,
          { status: 200, headers: { "Content-Type": "application/javascript" } }
        );
      }

      if (url.pathname === "/search") {
        const q = url.searchParams.get("q") ?? "";
        return new Response(
          `<!doctype html><html><body><div>Results for: ${q}</div></body></html>`,
          { status: 200, headers: { "Content-Type": "text/html" } }
        );
      }

      return new Response(
        `<!doctype html><html><head><script src="/assets/app.js"></script></head><body>Home</body></html>`,
        { status: 200, headers: { "Content-Type": "text/html" } }
      );
    },
  });
}

function makeTestCase(id: string, code: string, agentType: string, route?: string): TestCaseRecord {
  return {
    id,
    run_id: "run_step7",
    code,
    category: "security",
    title: `Test ${code}`,
    agent_type: agentType,
    priority: "p0",
    steps_json: "[]",
    expected: "No defects",
    actual: null,
    status: "pending",
    severity: null,
    duration_ms: null,
    depends_on_json: "[]",
    requirement_ids_json: "[]",
    requires_destructive: 0,
    target_route: route ?? null,
  };
}

describe("Step 7 Backend, DB/RLS, Security Hygiene Agents & MCP Host", () => {
  let server: ReturnType<typeof createDefectiveServer>;
  let baseUrl = "";
  let workDir = "";
  let repoDir = "";

  beforeAll(() => {
    server = createDefectiveServer();
    baseUrl = `http://127.0.0.1:${server.port}`;
    workDir = mkdtempSync(join(tmpdir(), "torve-qa-step7-"));
    repoDir = join(workDir, "repo");

    mkdirSync(join(repoDir, "supabase", "migrations"), { recursive: true });
    writeFileSync(
      join(repoDir, "supabase", "migrations", "001_schema.sql"),
      `
        CREATE TABLE public.payments (
          id uuid PRIMARY KEY,
          amount integer NOT NULL
        );
        CREATE TABLE public.notes (
          id uuid PRIMARY KEY,
          user_id uuid NOT NULL,
          body text
        );
        ALTER TABLE public.notes ENABLE ROW LEVEL SECURITY;
        CREATE POLICY "users own notes" ON public.notes FOR ALL USING (auth.uid() = user_id);
      `
    );

    mkdirSync(join(repoDir, "src"), { recursive: true });
    writeFileSync(
      join(repoDir, "src", "config.ts"),
      `export const awsKey = "${FAKE_AWS_KEY}";\n`
    );
    writeFileSync(
      join(repoDir, ".env.example"),
      `AWS_ACCESS_KEY_ID=AKIA1234567890EXAMPLE\n`
    );
  });

  afterAll(() => {
    server.stop(true);
    try {
      rmSync(workDir, { recursive: true, force: true });
    } catch {
      // ignore Windows SQLite WAL handle
    }
  });

  function setupCtx(dbPath: string, executionMode: AuditConfig["executionMode"] = "full") {
    const db = getDb(dbPath);
    db.db
      .prepare(
        `INSERT OR IGNORE INTO runs (id, project_name, target_type, target_url, repo_path, execution_mode, model_preset, status, total_cost_usd, started_at)
         VALUES ('run_step7', 'Step 7', 'web', ?, ?, ?, 'eco', 'running', 0, ?)`
      )
      .run(baseUrl, repoDir, executionMode, new Date().toISOString());

    const hub = new WsHub();
    const browserPool = new HybridBrowserPool(hub);
    const evidenceStore = new EvidenceStore(db);
    const runController = new RunController(hub);
    const catalog = new TorveCatalog(db);
    const dummyTransport: LLMTransport = {
      async generate() {
        throw new Error("Should not call LLM in deterministic tests");
      },
    };
    const router = new TorveModelRouter({ db, catalog, transport: dummyTransport, hub });

    const config: AuditConfig = {
      projectName: "Step 7 Fixture",
      targetType: "web",
      targetUrl: baseUrl,
      repoPath: repoDir,
      executionMode,
      modelPreset: "eco",
      maxParallelAgents: 4,
      credentials: [],
    };

    const controller = new AbortController();
    return {
      db,
      hub,
      browserPool,
      evidenceStore,
      runController,
      router,
      config,
      signal: controller.signal,
    };
  }

  test("ApiFuzzerAgent catches 500 crashes & stack trace leaks in full mode, skips mutation fuzzing in prod_safe", async () => {
    const env = setupCtx(join(workDir, "api.sqlite"), "full");
    try {
      const agent = new ApiFuzzerAgent();
      const tc = makeTestCase("tc_api_1", "TC_API_01", "api_fuzzer", "/api/orders");
      env.db.db
        .prepare(
          `INSERT INTO test_cases (id, run_id, code, category, title, agent_type, priority, steps_json, expected, status)
           VALUES (?, 'run_step7', 'TC_API_01', 'api', 'Fuzz orders', 'api_fuzzer', 'p0', '[]', 'No 500', 'pending')`
        )
        .run(tc.id);

      const res = await agent.execute({
        runId: "run_step7",
        config: env.config,
        testCase: tc,
        router: env.router,
        browserPool: env.browserPool,
        evidenceStore: env.evidenceStore,
        hub: env.hub,
        db: env.db,
        runController: env.runController,
        signal: env.signal,
        agentId: "ag_api",
        agentName: "API-Fuzzer",
        color: "#FB923C",
      });

      expect(res.status).toBe("fail");
      expect(res.actual).toContain("server error");
      expect(res.actual).toContain("stack trace leak");
      expect(res.evidenceIds.length).toBe(1);

      const ev = env.evidenceStore.getById(res.evidenceIds[0])!;
      expect(ev.type).toBe("api_fuzz_report");

      // prod_safe skips malformed POST mutation fuzzing -> passes read-only checks
      const safeEnv = setupCtx(join(workDir, "api-safe.sqlite"), "prod_safe");
      const tcSafe = makeTestCase("tc_api_2", "TC_API_02", "api_fuzzer", "/api/orders");
      safeEnv.db.db
        .prepare(
          `INSERT INTO test_cases (id, run_id, code, category, title, agent_type, priority, steps_json, expected, status)
           VALUES (?, 'run_step7', 'TC_API_02', 'api', 'Safe orders', 'api_fuzzer', 'p0', '[]', 'Safe', 'pending')`
        )
        .run(tcSafe.id);
      const safeRes = await agent.execute({
        runId: "run_step7",
        config: safeEnv.config,
        testCase: tcSafe,
        router: safeEnv.router,
        browserPool: safeEnv.browserPool,
        evidenceStore: safeEnv.evidenceStore,
        hub: safeEnv.hub,
        db: safeEnv.db,
        runController: safeEnv.runController,
        signal: safeEnv.signal,
        agentId: "ag_api_safe",
        agentName: "API-Fuzzer-Safe",
        color: "#FB923C",
      });
      expect(safeRes.status).toBe("pass");
      safeEnv.db.close();
    } finally {
      env.db.close();
    }
  });

  test("DbRlsAgent flags payments missing RLS as critical, passes notes, and analyzePgRlsRows detects live PG issues", async () => {
    // Unit-test live Postgres row analyzer directly
    const pgFindings = analyzePgRlsRows(
      [
        { tablename: "orders", rowsecurity: false },
        { tablename: "audit_logs", rowsecurity: true },
        { tablename: "profiles", rowsecurity: true },
      ],
      [
        {
          tablename: "profiles",
          policyname: "open_write",
          cmd: "ALL",
          qual: "true",
          with_check: "true",
        },
      ]
    );
    expect(pgFindings.some((f) => f.table === "orders" && f.severity === "critical")).toBe(true);
    expect(pgFindings.some((f) => f.table === "audit_logs" && f.severity === "medium")).toBe(true);
    expect(pgFindings.some((f) => f.table === "profiles" && f.severity === "critical")).toBe(true);

    const env = setupCtx(join(workDir, "rls.sqlite"));
    try {
      const agent = new DbRlsAgent();
      const tc = makeTestCase("tc_rls_1", "TC_RLS_01", "db_rls");
      env.db.db
        .prepare(
          `INSERT INTO test_cases (id, run_id, code, category, title, agent_type, priority, steps_json, expected, status)
           VALUES (?, 'run_step7', 'TC_RLS_01', 'db_rls', 'RLS check', 'db_rls', 'p0', '[]', 'All RLS enabled', 'pending')`
        )
        .run(tc.id);

      const res = await agent.execute({
        runId: "run_step7",
        config: env.config,
        testCase: tc,
        router: env.router,
        browserPool: env.browserPool,
        evidenceStore: env.evidenceStore,
        hub: env.hub,
        db: env.db,
        runController: env.runController,
        signal: env.signal,
        agentId: "ag_rls",
        agentName: "RLS-Guard",
        color: "#A78BFA",
      });

      expect(res.status).toBe("fail");
      expect(res.severity).toBe("critical");
      expect(res.actual).toContain("payments");
      expect(res.actual).not.toContain('"notes"');
      expect(res.evidenceIds.length).toBe(1);
    } finally {
      env.db.close();
    }
  });

  test("SecurityHygieneAgent catches client bundle Stripe leak (redacted), repo AWS leak (ignoring .env.example), unauth admin route, and XSS canary", async () => {
    const env = setupCtx(join(workDir, "sec.sqlite"));
    try {
      const agent = new SecurityHygieneAgent();
      const tc = makeTestCase("tc_sec_1", "TC_SEC_01", "security_hygiene");
      env.db.db
        .prepare(
          `INSERT INTO test_cases (id, run_id, code, category, title, agent_type, priority, steps_json, expected, status)
           VALUES (?, 'run_step7', 'TC_SEC_01', 'security', 'Security hygiene', 'security_hygiene', 'p0', '[]', 'Clean', 'pending')`
        )
        .run(tc.id);

      const res = await agent.execute({
        runId: "run_step7",
        config: env.config,
        testCase: tc,
        router: env.router,
        browserPool: env.browserPool,
        evidenceStore: env.evidenceStore,
        hub: env.hub,
        db: env.db,
        runController: env.runController,
        signal: env.signal,
        agentId: "ag_sec",
        agentName: "Security-Bot",
        color: "#E879F9",
      });

      expect(res.status).toBe("fail");
      expect(res.severity).toBe("critical");
      expect(res.actual).toContain("client bundle secret leak");
      expect(res.actual).toContain("repo secret leak");
      expect(res.actual).toContain("/api/admin/users");
      expect(res.actual).toContain("reflected XSS canary");

      // Verify evidence file exists AND NEVER contains raw leaked secrets
      const ev = env.evidenceStore.getById(res.evidenceIds[0])!;
      expect(ev.type).toBe("security_report");
      const rawReport = readFileSync(ev.file_path, "utf8");
      expect(rawReport).not.toContain(FAKE_STRIPE_KEY);
      expect(rawReport).not.toContain(FAKE_AWS_KEY);
      expect(rawReport).toContain("****");
      expect(rawReport).not.toContain(".env.example");
    } finally {
      env.db.close();
    }
  });

  test("McpHostManager persists configs in SQLite and handles unreachable server gracefully", async () => {
    const db = getDb(join(workDir, "mcp.sqlite"));
    try {
      const manager = new McpHostManager(db);
      const saved = manager.saveConfigs([
        {
          id: "mcp_test",
          name: "Test Server",
          transport: "http",
          url: "http://127.0.0.1:59999/mcp",
          enabled: true,
        },
      ]);
      expect(saved.length).toBe(1);
      expect(manager.listConfigs()[0].id).toBe("mcp_test");

      const testRes = await manager.testConnection(saved[0]);
      expect(testRes.ok).toBe(false);
      expect(testRes.error).toBeDefined();
    } finally {
      db.close();
    }
  });
});
