import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type {
  RunAnalysis,
  RunRecord,
  SettingEntry,
  TestCaseRecord,
} from "@torve-qa/shared";
import { DEFAULT_SETTINGS, runMigrations } from "./schema";

export interface DbContext {
  db: Database;
  dbPath: string;
  isConnected: () => boolean;
  getSettings: () => Record<string, string>;
  getSettingEntries: () => SettingEntry[];
  setSettings: (updates: Record<string, string>) => Record<string, string>;
  listRuns: (limit?: number) => RunRecord[];
  getRun: (runId: string) => RunRecord | null;
  listTestCases: (runId: string) => TestCaseRecord[];
  countEvidence: (runId: string) => number;
  saveRunAnalysis: (analysis: RunAnalysis) => void;
  getRunAnalysis: (runId: string) => RunAnalysis | null;
  listTables: () => string[];
  close: () => void;
}

function resolveDataDir(): string {
  const configured = process.env.TORVE_QA_DATA_DIR?.trim();
  if (configured) {
    return resolve(configured);
  }
  // Walk up from packages/core if running inside the workspace, else use cwd
  const cwd = process.cwd();
  const base = cwd.replace(/\\/g, "/").endsWith("/packages/core")
    ? resolve(cwd, "..", "..")
    : cwd;
  return join(base, ".torve-qa");
}

let cachedContext: DbContext | null = null;

export function getDb(customPath?: string): DbContext {
  if (cachedContext && !customPath) {
    return cachedContext;
  }

  const dbPath = customPath
    ? resolve(customPath)
    : join(resolveDataDir(), "data.sqlite");

  mkdirSync(dirname(dbPath), { recursive: true });

  const db = new Database(dbPath, { create: true });
  runMigrations(db);

  // Seed default settings idempotently
  const seedStmt = db.prepare(
    "INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, ?)"
  );
  const now = new Date().toISOString();
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    seedStmt.run(key, value, now);
  }

  const ctx: DbContext = {
    db,
    dbPath,

    isConnected(): boolean {
      try {
        const row = db.query("SELECT 1 AS ok").get() as { ok: number } | null;
        return row?.ok === 1;
      } catch {
        return false;
      }
    },

    getSettings(): Record<string, string> {
      const rows = db
        .query("SELECT key, value FROM settings ORDER BY key ASC")
        .all() as Array<{ key: string; value: string }>;
      const result: Record<string, string> = {};
      for (const row of rows) {
        result[row.key] = row.value;
      }
      return result;
    },

    getSettingEntries(): SettingEntry[] {
      return db
        .query(
          "SELECT key, value, updated_at FROM settings ORDER BY key ASC"
        )
        .all() as SettingEntry[];
    },

    setSettings(updates: Record<string, string>): Record<string, string> {
      const upsert = db.prepare(`
        INSERT INTO settings (key, value, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET
          value = excluded.value,
          updated_at = excluded.updated_at
      `);
      const timestamp = new Date().toISOString();
      db.transaction(() => {
        for (const [key, value] of Object.entries(updates)) {
          upsert.run(key, String(value), timestamp);
        }
      })();
      return ctx.getSettings();
    },

    listRuns(limit = 50): RunRecord[] {
      return db
        .query(
          `SELECT id, project_name, target_type, target_url, repo_path,
                  execution_mode, model_preset, status, score, release_gate,
                  total_cost_usd, config_json, started_at, finished_at,
                  parent_run_id, git_commit, git_branch, is_smart_retest
           FROM runs
           ORDER BY started_at DESC
           LIMIT ?`
        )
        .all(limit) as RunRecord[];
    },

    getRun(runId: string): RunRecord | null {
      const row = db
        .query(
          `SELECT id, project_name, target_type, target_url, repo_path,
                  execution_mode, model_preset, status, score, release_gate,
                  total_cost_usd, config_json, started_at, finished_at,
                  parent_run_id, git_commit, git_branch, is_smart_retest
           FROM runs
           WHERE id = ?`
        )
        .get(runId) as RunRecord | null;
      return row ?? null;
    },

    listTestCases(runId: string): TestCaseRecord[] {
      return db
        .query(
          `SELECT id, run_id, code, category, title, agent_type, priority,
                  steps_json, expected, actual, status, severity, duration_ms,
                  depends_on_json, requirement_ids_json, requires_destructive, target_route,
                  is_flaky, retry_count, verified_fail, cache_hit, healed_count
           FROM test_cases
           WHERE run_id = ?
           ORDER BY code ASC`
        )
        .all(runId) as TestCaseRecord[];
    },

    countEvidence(runId: string): number {
      const row = db
        .query("SELECT COUNT(*) AS cnt FROM evidence WHERE run_id = ?")
        .get(runId) as { cnt: number } | null;
      return row?.cnt ?? 0;
    },

    saveRunAnalysis(analysis: RunAnalysis): void {
      db.prepare(
        `INSERT INTO run_analysis (
          run_id, score_breakdown_json, traceability_json, root_causes_json,
          roadmap_json, executive_summary, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(run_id) DO UPDATE SET
          score_breakdown_json = excluded.score_breakdown_json,
          traceability_json = excluded.traceability_json,
          root_causes_json = excluded.root_causes_json,
          roadmap_json = excluded.roadmap_json,
          executive_summary = excluded.executive_summary,
          updated_at = excluded.updated_at`
      ).run(
        analysis.runId,
        JSON.stringify(analysis.scoreBreakdown),
        JSON.stringify(analysis.traceability),
        JSON.stringify(analysis.rootCauses),
        JSON.stringify(analysis.roadmap),
        analysis.executiveSummary,
        analysis.generatedAt
      );
    },

    getRunAnalysis(runId: string): RunAnalysis | null {
      const row = db
        .query(
          `SELECT run_id, score_breakdown_json, traceability_json, root_causes_json,
                  roadmap_json, executive_summary, updated_at
           FROM run_analysis
           WHERE run_id = ?`
        )
        .get(runId) as {
        run_id: string;
        score_breakdown_json: string;
        traceability_json: string;
        root_causes_json: string;
        roadmap_json: string;
        executive_summary: string;
        updated_at: string;
      } | null;
      if (!row) return null;
      return {
        runId: row.run_id,
        scoreBreakdown: JSON.parse(row.score_breakdown_json),
        traceability: JSON.parse(row.traceability_json),
        rootCauses: JSON.parse(row.root_causes_json),
        roadmap: JSON.parse(row.roadmap_json),
        executiveSummary: row.executive_summary,
        generatedAt: row.updated_at,
      };
    },

    listTables(): string[] {
      const rows = db
        .query(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC"
        )
        .all() as Array<{ name: string }>;
      return rows.map((r) => r.name);
    },

    close(): void {
      db.close();
      if (cachedContext === ctx) {
        cachedContext = null;
      }
    },
  };

  if (!customPath) {
    cachedContext = ctx;
  }

  return ctx;
}
