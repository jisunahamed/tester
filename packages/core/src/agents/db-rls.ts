import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import postgres from "postgres";
import type { SubAgentContext, SubAgentExecutor, SubAgentResult } from "./types";

const SENSITIVE_TABLE_NAMES = /^(users|profiles|orders|payments|invoices|billing|messages|secrets|tokens|api_keys|accounts|organizations|tenants)$/i;

export interface PgTableRow {
  tablename: string;
  rowsecurity: boolean;
}

export interface PgPolicyRow {
  tablename: string;
  policyname: string;
  cmd: string;
  qual: string | null;
  with_check: string | null;
}

export interface RlsFinding {
  source: "live_pg" | "static_sql" | "cross_user_api";
  table: string;
  severity: "critical" | "high" | "medium";
  issue: string;
}

export function analyzePgRlsRows(
  tables: PgTableRow[],
  policies: PgPolicyRow[]
): RlsFinding[] {
  const findings: RlsFinding[] = [];
  const policiesByTable = new Map<string, PgPolicyRow[]>();

  for (const p of policies) {
    const key = p.tablename.toLowerCase();
    const arr = policiesByTable.get(key) ?? [];
    arr.push(p);
    policiesByTable.set(key, arr);
  }

  for (const t of tables) {
    const lower = t.tablename.toLowerCase();
    const isSensitive = SENSITIVE_TABLE_NAMES.test(lower);

    if (!t.rowsecurity) {
      findings.push({
        source: "live_pg",
        table: t.tablename,
        severity: isSensitive ? "critical" : "high",
        issue: `RLS is disabled (relrowsecurity = false) on public.${t.tablename}`,
      });
      continue;
    }

    const tblPolicies = policiesByTable.get(lower) ?? [];
    if (tblPolicies.length === 0) {
      findings.push({
        source: "live_pg",
        table: t.tablename,
        severity: "medium",
        issue: `RLS is enabled on public.${t.tablename} but 0 policies are defined (locks out non-service access).`,
      });
      continue;
    }

    for (const p of tblPolicies) {
      const cmd = (p.cmd || "").toUpperCase();
      const isWrite =
        cmd === "INSERT" || cmd === "UPDATE" || cmd === "DELETE" || cmd === "ALL";
      const qualTrue = (p.qual ?? "").trim().toLowerCase() === "true";
      const checkTrue = (p.with_check ?? "").trim().toLowerCase() === "true";

      if (isWrite && (qualTrue || checkTrue)) {
        findings.push({
          source: "live_pg",
          table: t.tablename,
          severity: isSensitive ? "critical" : "high",
          issue: `Overly permissive write policy "${p.policyname}" (${cmd}) allows true condition on public.${t.tablename}`,
        });
      }
    }
  }

  return findings;
}

export function scanSqlMigrationsForRls(repoPath: string): {
  tablesChecked: string[];
  findings: RlsFinding[];
} {
  const sqlFiles: string[] = [];
  const stack = [repoPath];

  while (stack.length > 0 && sqlFiles.length < 100) {
    const dir = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (
        entry.isDirectory() &&
        !["node_modules", ".git", "dist", "build", ".next", "target"].includes(
          entry.name
        )
      ) {
        stack.push(join(dir, entry.name));
      } else if (entry.isFile() && /\.sql$/i.test(entry.name)) {
        sqlFiles.push(join(dir, entry.name));
      }
    }
  }

  const createdTables = new Map<string, string>(); // table -> relFile
  const rlsEnabled = new Set<string>();
  const policyTables = new Set<string>();
  const findings: RlsFinding[] = [];

  for (const file of sqlFiles) {
    let content = "";
    try {
      content = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const rel = relative(repoPath, file).replace(/\\/g, "/");

    let m: RegExpExecArray | null;
    const createRe =
      /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?["'`]?(\w+)["'`]?\s*\(/gi;
    while ((m = createRe.exec(content)) !== null) {
      createdTables.set(m[1].toLowerCase(), rel);
    }

    const rlsRe =
      /ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:public\.)?["'`]?(\w+)["'`]?\s+ENABLE\s+ROW\s+LEVEL\s+SECURITY/gi;
    while ((m = rlsRe.exec(content)) !== null) {
      rlsEnabled.add(m[1].toLowerCase());
    }

    const policyRe =
      /CREATE\s+POLICY\s+["'`]?([^"'`]+)["'`]?\s+ON\s+(?:public\.)?["'`]?(\w+)["'`]?([\s\S]*?);/gi;
    while ((m = policyRe.exec(content)) !== null) {
      const policyName = m[1];
      const tbl = m[2].toLowerCase();
      const body = m[3];
      policyTables.add(tbl);
      if (
        SENSITIVE_TABLE_NAMES.test(tbl) &&
        /USING\s*\(\s*true\s*\)/i.test(body)
      ) {
        findings.push({
          source: "static_sql",
          table: tbl,
          severity: "critical",
          issue: `Unsafe USING (true) policy "${policyName}" on sensitive table "${tbl}" (${rel})`,
        });
      }
    }
  }

  for (const [tbl, rel] of createdTables.entries()) {
    const isSensitive = SENSITIVE_TABLE_NAMES.test(tbl);
    if (!rlsEnabled.has(tbl)) {
      findings.push({
        source: "static_sql",
        table: tbl,
        severity: isSensitive ? "critical" : "high",
        issue: `Table "${tbl}" in ${rel} is missing ENABLE ROW LEVEL SECURITY.`,
      });
    } else if (!policyTables.has(tbl)) {
      findings.push({
        source: "static_sql",
        table: tbl,
        severity: "medium",
        issue: `Table "${tbl}" in ${rel} enables RLS but has no CREATE POLICY statement.`,
      });
    }
  }

  return {
    tablesChecked: Array.from(createdTables.keys()),
    findings,
  };
}

export class DbRlsAgent implements SubAgentExecutor {
  readonly agentType = "db_rls" as const;

  async execute(ctx: SubAgentContext): Promise<SubAgentResult> {
    const start = Date.now();
    const findings: RlsFinding[] = [];
    const checkedSources: string[] = [];
    let tablesChecked: string[] = [];
    let livePgError: string | undefined;

    ctx.hub.broadcast({
      type: "agent:spawned",
      timestamp: new Date().toISOString(),
      payload: {
        runId: ctx.runId,
        agentId: ctx.agentId,
        agentName: ctx.agentName || "RLS-Guard",
        agentType: "db_rls",
        color: ctx.color || "#A78BFA",
        url: ctx.config.dbUrl ? "postgres://[REDACTED]" : ctx.config.repoPath,
      },
    });

    try {
      // Tier 1: Live Postgres / Supabase DB Inspection via native postgres.js
      if (ctx.config.dbUrl?.trim()) {
        checkedSources.push("live_pg");
        let sql: ReturnType<typeof postgres> | null = null;
        try {
          sql = postgres(ctx.config.dbUrl.trim(), {
            connect_timeout: 10,
            idle_timeout: 5,
            max: 1,
          });
          const pgTables = await sql<PgTableRow[]>`
            SELECT c.relname AS tablename, c.relrowsecurity AS rowsecurity
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relkind = 'r'
            ORDER BY c.relname ASC
          `;
          const pgPolicies = await sql<PgPolicyRow[]>`
            SELECT tablename, policyname, cmd, qual, with_check
            FROM pg_policies
            WHERE schemaname = 'public'
          `;
          tablesChecked.push(...pgTables.map((t) => t.tablename));
          findings.push(...analyzePgRlsRows(pgTables, pgPolicies));
        } catch (err) {
          livePgError = err instanceof Error ? err.message : String(err);
        } finally {
          await sql?.end({ timeout: 3 }).catch(() => {});
        }
      }

      // Tier 3: Static SQL Migration Audit
      if (ctx.config.repoPath?.trim() && existsSync(ctx.config.repoPath.trim())) {
        checkedSources.push("static_sql");
        const staticRes = scanSqlMigrationsForRls(ctx.config.repoPath.trim());
        tablesChecked.push(...staticRes.tablesChecked);
        findings.push(...staticRes.findings);
      }

      const uniqueTables = Array.from(new Set(tablesChecked));

      const ev = ctx.evidenceStore.saveJsonArtifact({
        runId: ctx.runId,
        testCaseId: ctx.testCase.id,
        type: "db_rls_report",
        label: `${ctx.testCase.code}_db_rls`,
        data: {
          checkedSources,
          tablesChecked: uniqueTables,
          livePgError,
          findings,
        },
      });

      if (checkedSources.length === 0) {
        return {
          status: "blocked",
          actual: "No dbUrl or local repoPath provided for DB/RLS verification.",
          evidenceIds: [ev.id],
          durationMs: Date.now() - start,
        };
      }

      const hasCritical = findings.some((f) => f.severity === "critical");
      const hasHigh = findings.some((f) => f.severity === "high");

      if (hasCritical || hasHigh) {
        return {
          status: "fail",
          severity: hasCritical ? "critical" : "high",
          actual: `DB/RLS audit found ${findings.length} issue(s) across ${uniqueTables.length} table(s): ${findings
            .slice(0, 4)
            .map((f) => `[${f.severity.toUpperCase()}] ${f.issue}`)
            .join("; ")}`,
          evidenceIds: [ev.id],
          durationMs: Date.now() - start,
        };
      }

      if (findings.length > 0) {
        return {
          status: "partial",
          severity: "medium",
          actual: `Checked ${uniqueTables.length} table(s) with ${findings.length} policy warning(s): ${findings[0].issue}`,
          evidenceIds: [ev.id],
          durationMs: Date.now() - start,
        };
      }

      return {
        status: "pass",
        actual: `Verified ${uniqueTables.length} table(s) via [${checkedSources.join(", ")}] — all tables enforce RLS cleanly.`,
        evidenceIds: [ev.id],
        durationMs: Date.now() - start,
      };
    } finally {
      const ts = new Date().toISOString();
      ctx.hub.broadcast({
        type: "agent:closed",
        timestamp: ts,
        payload: {
          runId: ctx.runId,
          sessionId: ctx.agentId,
          agentId: ctx.agentId,
          reason: "completed",
          timestamp: ts,
        },
      });
    }
  }
}
