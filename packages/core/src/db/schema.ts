import type { Database } from "bun:sqlite";

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: "initial_schema",
    sql: `
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        project_name TEXT NOT NULL,
        target_type TEXT NOT NULL,
        target_url TEXT,
        repo_path TEXT,
        execution_mode TEXT NOT NULL,
        model_preset TEXT NOT NULL,
        status TEXT NOT NULL,
        score INTEGER,
        release_gate TEXT,
        total_cost_usd REAL NOT NULL DEFAULT 0,
        config_json TEXT,
        started_at TEXT NOT NULL,
        finished_at TEXT
      );

      CREATE TABLE IF NOT EXISTS test_cases (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        code TEXT NOT NULL,
        category TEXT NOT NULL,
        title TEXT NOT NULL,
        agent_type TEXT NOT NULL,
        priority TEXT NOT NULL,
        steps_json TEXT NOT NULL,
        expected TEXT NOT NULL,
        actual TEXT,
        status TEXT NOT NULL,
        severity TEXT,
        duration_ms INTEGER,
        FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS evidence (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        test_case_id TEXT,
        type TEXT NOT NULL,
        file_path TEXT NOT NULL,
        metadata_json TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE,
        FOREIGN KEY (test_case_id) REFERENCES test_cases(id) ON DELETE SET NULL
      );

      CREATE TABLE IF NOT EXISTS agent_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        agent_name TEXT NOT NULL,
        color TEXT NOT NULL,
        event_type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS action_cache (
        cache_key TEXT PRIMARY KEY,
        url_pattern TEXT NOT NULL,
        action_intent TEXT NOT NULL,
        selector_json TEXT NOT NULL,
        hit_count INTEGER NOT NULL DEFAULT 0,
        last_verified_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_runs_started_at ON runs(started_at DESC);
      CREATE INDEX IF NOT EXISTS idx_test_cases_run_id ON test_cases(run_id);
      CREATE INDEX IF NOT EXISTS idx_evidence_run_id ON evidence(run_id);
      CREATE INDEX IF NOT EXISTS idx_agent_events_run_id ON agent_events(run_id);
    `,
  },
  {
    version: 2,
    name: "discovery_cache_and_test_case_metadata",
    sql: `
      CREATE TABLE IF NOT EXISTS discovery_cache (
        fingerprint_hash TEXT PRIMARY KEY,
        repo_path TEXT,
        target_url TEXT,
        result_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      ALTER TABLE test_cases ADD COLUMN depends_on_json TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE test_cases ADD COLUMN requirement_ids_json TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE test_cases ADD COLUMN requires_destructive INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE test_cases ADD COLUMN target_route TEXT;
    `,
  },
  {
    version: 3,
    name: "flake_fields_and_run_analysis",
    sql: `
      ALTER TABLE test_cases ADD COLUMN is_flaky INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE test_cases ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE test_cases ADD COLUMN verified_fail INTEGER NOT NULL DEFAULT 0;

      CREATE TABLE IF NOT EXISTS run_analysis (
        run_id TEXT PRIMARY KEY,
        score_breakdown_json TEXT NOT NULL,
        traceability_json TEXT NOT NULL,
        root_causes_json TEXT NOT NULL,
        roadmap_json TEXT NOT NULL,
        executive_summary TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE
      );
    `,
  },
  {
    version: 4,
    name: "action_cache_flow_cache_and_trace_fields",
    sql: `
      ALTER TABLE action_cache ADD COLUMN action_type TEXT NOT NULL DEFAULT 'click';
      ALTER TABLE action_cache ADD COLUMN fail_count INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE action_cache ADD COLUMN heal_count INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE action_cache ADD COLUMN last_healed_at TEXT;
      ALTER TABLE action_cache ADD COLUMN created_at TEXT;

      CREATE TABLE IF NOT EXISTS flow_cache (
        flow_key TEXT PRIMARY KEY,
        project_key TEXT NOT NULL,
        test_case_code TEXT NOT NULL,
        target_url_pattern TEXT NOT NULL,
        steps_json TEXT NOT NULL,
        expected_assertions_json TEXT NOT NULL,
        hit_count INTEGER NOT NULL DEFAULT 0,
        last_verified_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      ALTER TABLE test_cases ADD COLUMN cache_hit INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE test_cases ADD COLUMN healed_count INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 5,
    name: "git_diff_and_smart_retest_fields",
    sql: `
      ALTER TABLE runs ADD COLUMN parent_run_id TEXT;
      ALTER TABLE runs ADD COLUMN git_commit TEXT;
      ALTER TABLE runs ADD COLUMN git_branch TEXT;
      ALTER TABLE runs ADD COLUMN is_smart_retest INTEGER NOT NULL DEFAULT 0;
    `,
  },
];

export function runMigrations(db: Database): void {
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");

  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const checkStmt = db.prepare(
    "SELECT version FROM schema_migrations WHERE version = ?"
  );
  const insertStmt = db.prepare(
    "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)"
  );

  for (const migration of MIGRATIONS) {
    const existing = checkStmt.get(migration.version);
    if (!existing) {
      db.transaction(() => {
        db.exec(migration.sql);
        insertStmt.run(
          migration.version,
          migration.name,
          new Date().toISOString()
        );
      })();
    }
  }
}

export const DEFAULT_SETTINGS: Record<string, string> = {
  torve_api_base_url: "https://api.torveai.com/v1",
  torve_api_key: "",
  default_execution_mode: "prod_safe",
  default_model_preset: "balanced",
};
