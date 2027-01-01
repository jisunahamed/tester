import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getDb } from "../../db/client";
import { createCoreServer } from "../../server";
import {
  compareRuns,
  createSmartRetestRun,
  getGitSnapshot,
  previewSmartRetest,
} from "../index";

function runGitSync(cwd: string, args: string[]) {
  const res = Bun.spawnSync(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (res.exitCode !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed: ${new TextDecoder().decode(res.stderr)}`
    );
  }
  return new TextDecoder().decode(res.stdout).trim();
}

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function safeRm(dir: string) {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Windows SQLite WAL handle timing
  }
}

describe("Step 14: Git-Diff Smart Retest Engine & Run-to-Run Regression Diff", () => {
  test("previewSmartRetest selects impacted + prior failed + prerequisite closure and creates child run", async () => {
    const repoDir = makeTempDir("torve-git-retest-");
    const dbDir = makeTempDir("torve-db-retest-");
    const db = getDb(join(dbDir, "data.sqlite"));

    try {
      // Init real temp Git repo
      runGitSync(repoDir, ["init"]);
      runGitSync(repoDir, ["config", "user.email", "qa@torve.test"]);
      runGitSync(repoDir, ["config", "user.name", "Torve QA"]);

      mkdirSync(join(repoDir, "app", "login"), { recursive: true });
      mkdirSync(join(repoDir, "app", "orders"), { recursive: true });
      mkdirSync(join(repoDir, "app", "settings"), { recursive: true });
      mkdirSync(join(repoDir, "app", "api", "orders"), { recursive: true });
      mkdirSync(join(repoDir, "supabase", "migrations"), { recursive: true });

      writeFileSync(join(repoDir, "app", "login", "page.tsx"), "export default () => 'login';\n");
      writeFileSync(join(repoDir, "app", "orders", "page.tsx"), "export default () => 'orders v1';\n");
      writeFileSync(join(repoDir, "app", "settings", "page.tsx"), "export default () => 'settings';\n");
      writeFileSync(join(repoDir, "app", "api", "orders", "route.ts"), "export async function GET() { return new Response('ok'); }\n");
      writeFileSync(join(repoDir, "supabase", "migrations", "001_orders.sql"), "CREATE TABLE orders (id uuid PRIMARY KEY);\n");

      runGitSync(repoDir, ["add", "."]);
      runGitSync(repoDir, ["commit", "-m", "v1 baseline"]);
      const snapV1 = await getGitSnapshot(repoDir);
      expect(snapV1.isGitRepo).toBe(true);
      expect(snapV1.commitSha).toBeTruthy();

      // Seed baseline run with 5 test cases
      db.db
        .prepare(
          `INSERT INTO runs (
            id, project_name, target_type, target_url, repo_path,
            execution_mode, model_preset, status, score, release_gate,
            total_cost_usd, config_json, started_at, git_commit, git_branch, is_smart_retest
          ) VALUES (?, ?, 'web', 'http://127.0.0.1:3000', ?, 'full', 'balanced', 'completed', 74, 'NEEDS_FIXES', 0.12, '{}', ?, ?, ?, 0)`
        )
        .run(
          "run_base",
          "Orders App",
          repoDir,
          new Date().toISOString(),
          snapV1.commitSha!,
          snapV1.branch ?? "main"
        );

      const insTc = db.db.prepare(
        `INSERT INTO test_cases (
          id, run_id, code, category, title, agent_type, priority,
          steps_json, expected, actual, status, severity, depends_on_json, target_route
        ) VALUES (?, 'run_base', ?, ?, ?, ?, 'p0', '[]', 'Works', ?, ?, ?, ?, ?)`
      );

      insTc.run("tc_1", "TC_LOGIN_01", "functional", "User Login", "browser_functional", "Passed", "pass", null, "[]", "/login");
      insTc.run("tc_2", "TC_ORDERS_01", "functional", "Create Order", "browser_functional", "Passed", "pass", null, '["TC_LOGIN_01"]', "/orders");
      insTc.run("tc_3", "TC_DB_01", "db_rls", "Orders RLS Policy", "db_rls", "RLS missing", "fail", "high", "[]", null);
      insTc.run("tc_4", "TC_SETTINGS_01", "functional", "Update Settings", "browser_functional", "Passed", "pass", null, "[]", "/settings");
      insTc.run("tc_5", "TC_UI_01", "ui", "Footer Alignment", "ui_inspector", "Passed", "pass", null, "[]", "/footer");

      // Modify app/orders/page.tsx and 001_orders.sql
      writeFileSync(join(repoDir, "app", "orders", "page.tsx"), "export default () => 'orders v2';\n");
      writeFileSync(
        join(repoDir, "supabase", "migrations", "001_orders.sql"),
        "CREATE TABLE orders (id uuid PRIMARY KEY);\nALTER TABLE orders ENABLE ROW LEVEL SECURITY;\n"
      );

      const preview = await previewSmartRetest({
        db,
        baseRunId: "run_base",
        includeUncommitted: true,
      });

      const selectedCodes = preview.items
        .filter((i) => i.selected)
        .map((i) => i.code)
        .sort();
      expect(selectedCodes).toEqual(["TC_DB_01", "TC_LOGIN_01", "TC_ORDERS_01"]);

      const loginItem = preview.items.find((i) => i.code === "TC_LOGIN_01");
      expect(loginItem?.isPrerequisite).toBe(true);

      const skippedCodes = preview.items
        .filter((i) => !i.selected)
        .map((i) => i.code)
        .sort();
      expect(skippedCodes).toEqual(["TC_SETTINGS_01", "TC_UI_01"]);
      expect(preview.skippedCount).toBe(2);
      expect(preview.estimatedSavingsPct).toBe(40);

      // Create child smart retest run
      const created = await createSmartRetestRun({
        db,
        baseRunId: "run_base",
        includeUncommitted: true,
      });
      expect(created.run.parent_run_id).toBe("run_base");
      expect(created.run.is_smart_retest).toBe(1);
      expect(created.run.git_commit).toBe(snapV1.commitSha!);
      expect(created.testCases.length).toBe(3);
      expect(created.testCases.every((t) => t.status === "pending")).toBe(true);
    } finally {
      db.close();
      safeRm(repoDir);
      safeRm(dbDir);
    }
  });

  test("compareRuns computes 74 → 92 IMPROVED diff and detects regressions sorted first", () => {
    const dbDir = makeTempDir("torve-db-diff-");
    const db = getDb(join(dbDir, "data.sqlite"));

    try {
      const insRun = db.db.prepare(
        `INSERT INTO runs (
          id, project_name, target_type, target_url, execution_mode, model_preset,
          status, score, release_gate, total_cost_usd, config_json, started_at, git_commit, git_branch
        ) VALUES (?, 'Orders App', 'web', 'http://127.0.0.1:3000', 'full', 'balanced', 'completed', ?, ?, ?, '{}', ?, ?, 'main')`
      );
      insRun.run("run_74", 74, "NEEDS_FIXES", 0.15, "2026-01-01T00:00:00Z", "aaaa111");
      insRun.run("run_92", 92, "READY", 0.08, "2026-01-01T01:00:00Z", "bbbb222");
      insRun.run("run_reg", 60, "BLOCKED", 0.11, "2026-01-01T02:00:00Z", "cccc333");

      const insTc = db.db.prepare(
        `INSERT INTO test_cases (
          id, run_id, code, category, title, agent_type, priority,
          steps_json, expected, actual, status, severity, is_flaky
        ) VALUES (?, ?, ?, ?, ?, 'browser_functional', 'p0', '[]', 'Works', ?, ?, ?, ?)`
      );

      // Baseline 74
      insTc.run("b1", "run_74", "TC_AUTH", "functional", "Auth", "OK", "pass", null, 0);
      insTc.run("b2", "run_74", "TC_PAY", "functional", "Payment", "500 err", "fail", "high", 0);
      insTc.run("b3", "run_74", "TC_RLS", "db_rls", "Orders RLS", "Open", "fail", "critical", 0);
      insTc.run("b4", "run_74", "TC_UI", "ui", "Layout", "OK", "pass", null, 0);

      // Target 92 (2 fixed, 0 regressed)
      insTc.run("t1", "run_92", "TC_AUTH", "functional", "Auth", "OK", "pass", null, 0);
      insTc.run("t2", "run_92", "TC_PAY", "functional", "Payment", "OK", "pass", null, 0);
      insTc.run("t3", "run_92", "TC_RLS", "db_rls", "Orders RLS", "OK", "pass", null, 0);
      insTc.run("t4", "run_92", "TC_UI", "ui", "Layout", "OK", "pass", null, 0);

      const improved = compareRuns(db, "run_74", "run_92");
      expect(improved.verdict).toBe("IMPROVED");
      expect(improved.scoreDelta).toBe(18);
      expect(improved.summary.fixed).toBe(2);
      expect(improved.summary.regressed).toBe(0);
      expect(improved.summary.stillPassing).toBe(2);
      expect(improved.categoryDeltas.length).toBe(6);

      // Target regression (TC_AUTH regressed from pass -> fail)
      insTc.run("r1", "run_reg", "TC_AUTH", "functional", "Auth", "Broken login", "fail", "critical", 0);
      insTc.run("r2", "run_reg", "TC_PAY", "functional", "Payment", "500 err", "fail", "high", 0);
      insTc.run("r3", "run_reg", "TC_RLS", "db_rls", "Orders RLS", "Open", "fail", "critical", 0);
      insTc.run("r4", "run_reg", "TC_UI", "ui", "Layout", "OK", "pass", null, 0);

      const regressed = compareRuns(db, "run_74", "run_reg");
      expect(["REGRESSED", "MIXED"]).toContain(regressed.verdict);
      expect(regressed.summary.regressed).toBe(1);
      expect(regressed.items[0].code).toBe("TC_AUTH");
      expect(regressed.items[0].diffStatus).toBe("regressed");
    } finally {
      db.close();
      safeRm(dbDir);
    }
  });

  test("HTTP endpoints /api/runs/:id/smart-retest/preview and /api/runs/compare work end-to-end", async () => {
    const dbDir = makeTempDir("torve-http-diff-");
    const db = getDb(join(dbDir, "data.sqlite"));
    const { server, stop } = createCoreServer({ db, port: 0 });

    try {
      const baseUrl = `http://127.0.0.1:${server.port}`;

      db.db
        .prepare(
          `INSERT INTO runs (id, project_name, target_type, execution_mode, model_preset, status, score, release_gate, total_cost_usd, config_json, started_at)
           VALUES ('r1', 'Demo', 'web', 'full', 'balanced', 'completed', 74, 'NEEDS_FIXES', 0.1, '{}', '2026-01-01T00:00:00Z'),
                  ('r2', 'Demo', 'web', 'full', 'balanced', 'completed', 92, 'READY', 0.05, '{}', '2026-01-01T01:00:00Z')`
        )
        .run();
      db.db
        .prepare(
          `INSERT INTO test_cases (id, run_id, code, category, title, agent_type, priority, steps_json, expected, status)
           VALUES ('c1', 'r1', 'TC_1', 'functional', 'Flow', 'browser_functional', 'p0', '[]', 'OK', 'fail'),
                  ('c2', 'r2', 'TC_1', 'functional', 'Flow', 'browser_functional', 'p0', '[]', 'OK', 'pass')`
        )
        .run();

      const prevRes = await fetch(`${baseUrl}/api/runs/r1/smart-retest/preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(prevRes.status).toBe(200);
      const prevJson = (await prevRes.json()) as any;
      expect(prevJson.ok).toBe(true);
      expect(prevJson.preview.selectedCount).toBe(1);

      const cmpRes = await fetch(`${baseUrl}/api/runs/compare?base=r1&target=r2`);
      expect(cmpRes.status).toBe(200);
      const cmpJson = (await cmpRes.json()) as any;
      expect(cmpJson.ok).toBe(true);
      expect(cmpJson.diff.scoreDelta).toBe(18);
      expect(cmpJson.diff.verdict).toBe("IMPROVED");
    } finally {
      stop();
      db.close();
      safeRm(dbDir);
    }
  });
});
