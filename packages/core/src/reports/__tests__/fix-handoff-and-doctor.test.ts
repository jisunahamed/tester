import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { getDb } from "../../db/client";
import { EvidenceStore } from "../../evidence";
import { createCoreServer } from "../../server";
import { buildFixHandoff, saveFixHandoffToDisk } from "../fix-handoff";

function safeRm(dir: string) {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Windows SQLite WAL handle timing
  }
}

describe("Step 15: Fix Handoff Pack (Redacted), System Doctor & Production Static UI Serving", () => {
  test("buildFixHandoff filters priorities, customizes target agent, strictly redacts secrets, and rejects path traversal", async () => {
    const dbDir = mkdtempSync(join(tmpdir(), "torve-s15-handoff-"));
    const db = getDb(join(dbDir, "data.sqlite"));
    const evidenceStore = new EvidenceStore(db);

    try {
      db.db
        .prepare(
          `INSERT INTO runs (
            id, project_name, target_type, target_url, repo_path,
            execution_mode, model_preset, status, score, release_gate,
            total_cost_usd, config_json, started_at, git_commit, git_branch
          ) VALUES ('run_s15', 'Checkout Suite', 'web', 'http://127.0.0.1:3000', ?, 'full', 'balanced', 'completed', 58, 'BLOCKED', 0.14, '{}', '2026-01-01T00:00:00Z', 'abcdef123456', 'main')`
        )
        .run(dbDir);

      const insTc = db.db.prepare(
        `INSERT INTO test_cases (
          id, run_id, code, category, title, agent_type, priority,
          steps_json, expected, actual, status, severity, target_route
        ) VALUES (?, 'run_s15', ?, ?, ?, 'browser_functional', 'p0', ?, 'Expected OK', ?, 'fail', ?, ?)`
      );

      const fakeStripeKey = ["sk", "live", "51SecretHandoffTest999999999999"].join("_");

      insTc.run(
        "tc_p0",
        "TC_RLS_01",
        "db_rls",
        "Orders table missing RLS",
        JSON.stringify(["Query orders as user B"]),
        "Cross-tenant rows returned",
        "critical",
        "supabase/migrations/001_orders.sql"
      );
      insTc.run(
        "tc_p1",
        "TC_API_01",
        "api",
        "Checkout endpoint 500 crash",
        JSON.stringify(["POST /api/checkout with empty body"]),
        `HTTP 500 leaked ${fakeStripeKey}`,
        "high",
        "/api/checkout"
      );
      insTc.run(
        "tc_p2",
        "TC_UI_01",
        "ui",
        "Mobile button overflow",
        JSON.stringify(["Open /footer at 375px width"]),
        "Button clips right edge",
        "medium",
        "/footer"
      );

      evidenceStore.saveJsonArtifact({
        runId: "run_s15",
        testCaseId: "tc_p1",
        type: "api_fuzz_report",
        label: "checkout-500",
        data: {
          error: "Internal Server Error",
          leakedHeader: fakeStripeKey,
        },
      });

      // Full pack (P0, P1, P2) tailored for claude_code
      const fullPack = await buildFixHandoff({
        db,
        evidenceStore,
        runId: "run_s15",
        targetAgent: "claude_code",
        priorities: ["P0", "P1", "P2"],
      });
      expect(fullPack.tasks.length).toBe(3);
      expect(fullPack.estimatedTokens).toBeGreaterThan(20);
      expect(fullPack.markdownPrompt).toContain("claude_code");
      expect(fullPack.markdownPrompt).toContain("TC_RLS_01");
      expect(fullPack.markdownPrompt).toContain("TC_API_01");
      expect(fullPack.markdownPrompt).toContain("TC_UI_01");

      // Strict redaction assertions
      expect(fullPack.markdownPrompt).not.toContain(fakeStripeKey);
      expect(JSON.stringify(fullPack.tasks)).not.toContain(fakeStripeKey);

      // P0-only filter
      const p0Pack = await buildFixHandoff({
        db,
        evidenceStore,
        runId: "run_s15",
        targetAgent: "codex",
        priorities: ["P0"],
      });
      expect(p0Pack.tasks.length).toBe(1);
      expect(p0Pack.tasks[0].priority).toBe("P0");
      expect(p0Pack.markdownPrompt).toContain("codex");

      // Save cleanly
      const saved = saveFixHandoffToDisk({
        pack: fullPack,
        format: "prompt",
        outputDir: dbDir,
        allowedRoot: dbDir,
      });
      expect(existsSync(saved.filePath)).toBe(true);
      expect(readFileSync(saved.filePath, "utf8")).not.toContain(fakeStripeKey);

      // Reject path traversal
      expect(() =>
        saveFixHandoffToDisk({
          pack: fullPack,
          format: "prompt",
          outputDir: dbDir,
          allowedRoot: dbDir,
          filename: "../escape.md",
        })
      ).toThrow(/Path traversal/i);
    } finally {
      db.close();
      safeRm(dbDir);
    }
  });

  test("System Doctor, handoff HTTP endpoint, and production static UI serving work end-to-end", async () => {
    const dbDir = mkdtempSync(join(tmpdir(), "torve-s15-http-"));
    const db = getDb(join(dbDir, "data.sqlite"));
    const uiDistDir = resolve(process.cwd(), "apps", "desktop", "dist");
    const core = createCoreServer({
      db,
      port: 0,
      staticUiDir: existsSync(join(uiDistDir, "index.html")) ? uiDistDir : null,
    });

    try {
      const baseUrl = `http://127.0.0.1:${core.port}`;

      // 1. System Doctor
      const docRes = await fetch(`${baseUrl}/api/system/doctor`);
      expect(docRes.status).toBe(200);
      const docJson = (await docRes.json()) as any;
      expect(docJson.ok).toBe(true);
      const ids = (docJson.report.checks as Array<{ id: string }>).map((c) => c.id);
      for (const expectedId of [
        "bun",
        "sqlite",
        "torve_api",
        "patchright_browser",
        "git",
        "desktop_sandbox",
        "rust_tauri",
      ]) {
        expect(ids).toContain(expectedId);
      }

      // 2. Seed run + GET /api/runs/:id/handoff
      db.db
        .prepare(
          `INSERT INTO runs (id, project_name, target_type, execution_mode, model_preset, status, score, release_gate, total_cost_usd, config_json, started_at)
           VALUES ('r_http', 'Http App', 'web', 'full', 'balanced', 'completed', 80, 'NEEDS_FIXES', 0.05, '{}', '2026-01-01T00:00:00Z')`
        )
        .run();
      db.db
        .prepare(
          `INSERT INTO test_cases (id, run_id, code, category, title, agent_type, priority, steps_json, expected, status, severity)
           VALUES ('c_http', 'r_http', 'TC_1', 'functional', 'Broken submit', 'browser_functional', 'p0', '[]', 'OK', 'fail', 'high')`
        )
        .run();

      const hoRes = await fetch(
        `${baseUrl}/api/runs/r_http/handoff?format=prompt&target=codex`
      );
      expect(hoRes.status).toBe(200);
      const hoJson = (await hoRes.json()) as any;
      expect(hoJson.ok).toBe(true);
      expect(hoJson.pack.markdownPrompt).toContain("codex");
      expect(hoJson.pack.markdownPrompt).toContain("TC_1");

      // 3. Production static UI serving (if built)
      if (existsSync(join(uiDistDir, "index.html"))) {
        const uiRes = await fetch(`${baseUrl}/`);
        expect(uiRes.status).toBe(200);
        expect(uiRes.headers.get("content-type")).toContain("text/html");
        const html = await uiRes.text();
        expect(html.toLowerCase()).toContain("<!doctype html>");
      }
    } finally {
      core.stop();
      db.close();
      safeRm(dbDir);
    }
  });
});
