import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import type {
  GitChangedFile,
  GitRepoSnapshot,
  RunRecord,
  SmartRetestItem,
  SmartRetestPreview,
  TestCaseRecord,
} from "@torve-qa/shared";
import { safeParseJsonArray } from "../agents/types";
import type { DbContext } from "../db/client";

async function runGit(
  repoPath: string,
  args: string[],
  timeoutMs = 10_000
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(["git", ...args], {
    cwd: repoPath,
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
  });
  const timer = setTimeout(() => {
    try {
      proc.kill();
    } catch {}
  }, timeoutMs);
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text().catch(() => ""),
      new Response(proc.stderr).text().catch(() => ""),
      proc.exited.catch(() => 1),
    ]);
    return { exitCode, stdout: stdout.trim(), stderr: stderr.trim() };
  } finally {
    clearTimeout(timer);
  }
}

export async function getGitSnapshot(repoPath: string): Promise<GitRepoSnapshot> {
  if (!repoPath?.trim() || !existsSync(repoPath.trim())) {
    return { isGitRepo: false, dirty: false, error: "Repo path does not exist." };
  }
  const cwd = repoPath.trim();
  const check = await runGit(cwd, ["rev-parse", "--is-inside-work-tree"]);
  if (check.exitCode !== 0 || check.stdout !== "true") {
    return { isGitRepo: false, dirty: false, error: "Not a Git repository." };
  }

  const [headRes, branchRes, statusRes] = await Promise.all([
    runGit(cwd, ["rev-parse", "HEAD"]),
    runGit(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]),
    runGit(cwd, ["status", "--porcelain"]),
  ]);

  const commitSha = headRes.exitCode === 0 ? headRes.stdout : undefined;
  return {
    isGitRepo: true,
    branch: branchRes.exitCode === 0 ? branchRes.stdout : undefined,
    commitSha,
    shortSha: commitSha ? commitSha.slice(0, 7) : undefined,
    dirty: statusRes.stdout.length > 0,
  };
}

function normalizePath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "").trim();
}

function mapStatusCode(code: string): GitChangedFile["status"] {
  const c = code.trim()[0]?.toUpperCase();
  if (c === "A") return "added";
  if (c === "D") return "deleted";
  if (c === "R") return "renamed";
  if (c === "?") return "untracked";
  return "modified";
}

export async function getGitChangedFiles(
  repoPath: string,
  opts?: { baseRef?: string; includeUncommitted?: boolean }
): Promise<{
  baseRefUsed: string;
  files: GitChangedFile[];
  snapshot: GitRepoSnapshot;
}> {
  const snapshot = await getGitSnapshot(repoPath);
  if (!snapshot.isGitRepo) {
    return { baseRefUsed: opts?.baseRef ?? "HEAD", files: [], snapshot };
  }

  const cwd = repoPath.trim();
  const baseRefUsed = opts?.baseRef?.trim() || "HEAD";
  const byPath = new Map<string, GitChangedFile>();

  // Committed diffs between baseRef and HEAD
  let diffRes = await runGit(cwd, [
    "diff",
    "--name-status",
    `${baseRefUsed}...HEAD`,
  ]);
  if (diffRes.exitCode !== 0) {
    diffRes = await runGit(cwd, [
      "diff",
      "--name-status",
      `${baseRefUsed}..HEAD`,
    ]);
  }
  if (diffRes.exitCode === 0 && diffRes.stdout) {
    for (const line of diffRes.stdout.split(/\r?\n/)) {
      const parts = line.split("\t").filter(Boolean);
      if (parts.length < 2) continue;
      const p = normalizePath(parts[parts.length - 1]);
      if (p) {
        byPath.set(p, { path: p, status: mapStatusCode(parts[0]) });
      }
    }
  }

  // Uncommitted (staged, unstaged, untracked)
  if (opts?.includeUncommitted !== false) {
    const statusRes = await runGit(cwd, ["status", "--porcelain"]);
    if (statusRes.exitCode === 0 && statusRes.stdout) {
      for (const line of statusRes.stdout.split(/\r?\n/)) {
        if (line.length < 4) continue;
        const code = line.slice(0, 2);
        let rawFile = line.slice(3).trim();
        if (rawFile.includes(" -> ")) {
          rawFile = rawFile.split(" -> ")[1].trim();
        }
        const p = normalizePath(rawFile.replace(/^"|"$/g, ""));
        if (p) {
          byPath.set(p, { path: p, status: mapStatusCode(code) });
        }
      }
    }
  }

  return {
    baseRefUsed,
    files: Array.from(byPath.values()),
    snapshot,
  };
}

function extractImpactedTokens(files: GitChangedFile[]): {
  routes: string[];
  tables: string[];
  hasDbChange: boolean;
  hasAuthOrSecurityChange: boolean;
  hasLayoutChange: boolean;
  hasExtensionChange: boolean;
  hasCliChange: boolean;
  hasDesktopChange: boolean;
} {
  const routes = new Set<string>();
  const tables = new Set<string>();
  let hasDbChange = false;
  let hasAuthOrSecurityChange = false;
  let hasLayoutChange = false;
  let hasExtensionChange = false;
  let hasCliChange = false;
  let hasDesktopChange = false;

  for (const f of files) {
    const lower = f.path.toLowerCase();

    // Next.js App/Pages routes
    const appPage = lower.match(/(?:^|\/)app\/(.+?)\/page\.(tsx|ts|jsx|js|mdx)$/);
    if (appPage) routes.add(`/${appPage[1]}`);
    const appApi = lower.match(/(?:^|\/)app\/(api\/.+?)\/route\.(ts|js|tsx|jsx)$/);
    if (appApi) routes.add(`/${appApi[1]}`);

    // Generic pages/routes/src
    const genericRoute = lower.match(
      /(?:^|\/)(?:pages|routes)\/([a-z0-9_-]+)(?:page)?\.(tsx|ts|jsx|js)$/
    );
    if (genericRoute) routes.add(`/${genericRoute[1]}`);

    // DB / Migrations
    if (
      /\.sql$/i.test(lower) ||
      lower.includes("supabase/migrations/") ||
      lower.includes("prisma/schema.prisma") ||
      lower.includes("drizzle/")
    ) {
      hasDbChange = true;
      const tbl = lower.match(/(?:\d+[_-])?([a-z0-9_]+)\.sql$/);
      if (tbl) tables.add(tbl[1]);
    }

    // Auth / Security / Config
    if (
      /(middleware|auth|\.env|next\.config|package\.json)/i.test(lower)
    ) {
      hasAuthOrSecurityChange = true;
    }

    // Shared layout / styles
    if (
      /(layout\.(tsx|ts|jsx|js)|globals\.css|index\.css|tailwind\.config)/i.test(
        lower
      )
    ) {
      hasLayoutChange = true;
    }

    if (lower.endsWith("manifest.json")) hasExtensionChange = true;
    if (/(^|\/)cli\.(ts|js|mjs)$/i.test(lower)) hasCliChange = true;
    if (lower.includes("src-tauri/")) hasDesktopChange = true;
  }

  return {
    routes: Array.from(routes),
    tables: Array.from(tables),
    hasDbChange,
    hasAuthOrSecurityChange,
    hasLayoutChange,
    hasExtensionChange,
    hasCliChange,
    hasDesktopChange,
  };
}

export async function previewSmartRetest(params: {
  db: DbContext;
  baseRunId: string;
  baseRef?: string;
  includeUncommitted?: boolean;
}): Promise<SmartRetestPreview> {
  const baseRun = params.db.getRun(params.baseRunId);
  if (!baseRun) {
    throw new Error(`Baseline run not found: ${params.baseRunId}`);
  }
  const repoPath = baseRun.repo_path?.trim() ?? "";
  const testCases = params.db.listTestCases(params.baseRunId);

  const effectiveBaseRef =
    params.baseRef?.trim() || baseRun.git_commit || "HEAD";

  const { baseRefUsed, files, snapshot } = repoPath
    ? await getGitChangedFiles(repoPath, {
        baseRef: effectiveBaseRef,
        includeUncommitted: params.includeUncommitted,
      })
    : {
        baseRefUsed: effectiveBaseRef,
        files: [] as GitChangedFile[],
        snapshot: { isGitRepo: false, dirty: false } as GitRepoSnapshot,
      };

  const impact = extractImpactedTokens(files);
  const reasonsByCode = new Map<string, string[]>();
  const tcByCode = new Map(testCases.map((tc) => [tc.code, tc]));
  const selectedCodes = new Set<string>();
  const prereqCodes = new Set<string>();

  const addReason = (code: string, reason: string) => {
    selectedCodes.add(code);
    const list = reasonsByCode.get(code) ?? [];
    if (!list.includes(reason)) list.push(reason);
    reasonsByCode.set(code, list);
  };

  for (const tc of testCases) {
    const tcHay = `${tc.target_route ?? ""} ${tc.title} ${tc.steps_json}`.toLowerCase();

    // 1. Always retest prior failures / partials / blocked
    if (
      tc.status === "fail" ||
      tc.status === "partial" ||
      tc.status === "blocked"
    ) {
      addReason(tc.code, "Previously failed/blocked in baseline run");
    }

    // 2. Route & API matching
    for (const r of impact.routes) {
      const stem = r.replace(/^\/(?:api\/)?/, "").toLowerCase();
      if (stem && tcHay.includes(stem)) {
        addReason(tc.code, `Route impacted by git diff (${r})`);
      }
    }

    // 3. DB / Migration matching
    if (impact.hasDbChange) {
      if (tc.agent_type === "db_rls" || tc.category === "db_rls") {
        addReason(tc.code, "Database migration/schema modified");
      } else {
        for (const t of impact.tables) {
          if (tcHay.includes(t)) {
            addReason(tc.code, `Table "${t}" migration modified`);
          }
        }
      }
    }

    // 4. Auth / Security / Config
    if (impact.hasAuthOrSecurityChange) {
      if (tc.agent_type === "security_hygiene") {
        addReason(tc.code, "Auth/middleware/config changed");
      } else if (/auth|login|sign/i.test(tc.title)) {
        addReason(tc.code, "Auth-related file changed");
      }
    }

    // 5. Global layout / styles
    if (impact.hasLayoutChange && tc.agent_type === "ui_inspector") {
      addReason(tc.code, "Global layout or stylesheet changed");
    }

    // 6. Platform-specific
    if (impact.hasExtensionChange && tc.agent_type === "extension_runner") {
      addReason(tc.code, "Extension manifest.json changed");
    }
    if (impact.hasCliChange && tc.agent_type === "cli_runner") {
      addReason(tc.code, "CLI entrypoint changed");
    }
    if (impact.hasDesktopChange && tc.agent_type === "os_desktop") {
      addReason(tc.code, "Desktop src-tauri/ files changed");
    }
  }

  // 7. Transitive Prerequisite Closure (dependsOn)
  const queue = Array.from(selectedCodes);
  while (queue.length > 0) {
    const code = queue.shift()!;
    const tc = tcByCode.get(code);
    if (!tc) continue;
    const deps = safeParseJsonArray(tc.depends_on_json);
    for (const depCode of deps) {
      if (!tcByCode.has(depCode)) continue;
      if (!selectedCodes.has(depCode)) {
        prereqCodes.add(depCode);
        queue.push(depCode);
      }
      const list = reasonsByCode.get(depCode) ?? [];
      const reason = `Required prerequisite for ${code}`;
      if (!list.includes(reason)) list.push(reason);
      reasonsByCode.set(depCode, list);
      selectedCodes.add(depCode);
    }
  }

  const items: SmartRetestItem[] = testCases.map((tc) => ({
    testCaseId: tc.id,
    code: tc.code,
    title: tc.title,
    category: tc.category,
    agentType: tc.agent_type,
    previousStatus: tc.status,
    selected: selectedCodes.has(tc.code),
    reasons: reasonsByCode.get(tc.code) ?? ["Unchanged (skipped)"],
    isPrerequisite: prereqCodes.has(tc.code) || undefined,
  }));

  const selectedCount = items.filter((i) => i.selected).length;
  const skippedCount = items.length - selectedCount;
  const estimatedSavingsPct =
    items.length > 0 ? Math.round((skippedCount / items.length) * 100) : 0;

  return {
    baseRunId: params.baseRunId,
    repoPath,
    baseRefUsed,
    currentCommit: snapshot.commitSha,
    branch: snapshot.branch,
    changedFiles: files,
    impactedRoutes: impact.routes,
    impactedTables: impact.tables,
    items,
    selectedCount,
    skippedCount,
    estimatedSavingsPct,
    warning: !snapshot.isGitRepo
      ? "Baseline run has no Git repository; selecting prior failures only."
      : undefined,
  };
}

export async function createSmartRetestRun(params: {
  db: DbContext;
  baseRunId: string;
  baseRef?: string;
  includeUncommitted?: boolean;
  selectedCodes?: string[];
}): Promise<{
  run: RunRecord;
  testCases: TestCaseRecord[];
  preview: SmartRetestPreview;
}> {
  const baseRun = params.db.getRun(params.baseRunId);
  if (!baseRun) {
    throw new Error(`Baseline run not found: ${params.baseRunId}`);
  }

  const preview = await previewSmartRetest({
    db: params.db,
    baseRunId: params.baseRunId,
    baseRef: params.baseRef,
    includeUncommitted: params.includeUncommitted,
  });

  const allCases = params.db.listTestCases(params.baseRunId);
  const byCode = new Map(allCases.map((c) => [c.code, c]));

  const chosenCodes = new Set<string>(
    params.selectedCodes
      ? params.selectedCodes.filter((c) => byCode.has(c))
      : preview.items.filter((i) => i.selected).map((i) => i.code)
  );

  // Ensure prerequisite closure even if user unchecked a dependency manually
  const q = Array.from(chosenCodes);
  while (q.length > 0) {
    const code = q.shift()!;
    const tc = byCode.get(code);
    if (!tc) continue;
    for (const dep of safeParseJsonArray(tc.depends_on_json)) {
      if (byCode.has(dep) && !chosenCodes.has(dep)) {
        chosenCodes.add(dep);
        q.push(dep);
      }
    }
  }

  const newRunId = `run_${randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();

  params.db.db.transaction(() => {
    params.db.db
      .prepare(
        `INSERT INTO runs (
          id, project_name, target_type, target_url, repo_path,
          execution_mode, model_preset, status, score, release_gate,
          total_cost_usd, config_json, started_at, finished_at,
          parent_run_id, git_commit, git_branch, is_smart_retest
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'idle', NULL, NULL, 0, ?, ?, NULL, ?, ?, ?, 1)`
      )
      .run(
        newRunId,
        `${baseRun.project_name} (Retest)`,
        baseRun.target_type,
        baseRun.target_url,
        baseRun.repo_path,
        baseRun.execution_mode,
        baseRun.model_preset,
        baseRun.config_json,
        now,
        params.baseRunId,
        preview.currentCommit ?? null,
        preview.branch ?? null
      );

    const insTc = params.db.db.prepare(
      `INSERT INTO test_cases (
        id, run_id, code, category, title, agent_type, priority,
        steps_json, expected, actual, status, severity, duration_ms,
        depends_on_json, requirement_ids_json, requires_destructive, target_route,
        is_flaky, retry_count, verified_fail, cache_hit, healed_count
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'pending', NULL, NULL, ?, ?, ?, ?, 0, 0, 0, 0, 0)`
    );

    for (const code of chosenCodes) {
      const tc = byCode.get(code)!;
      insTc.run(
        `tc_${randomUUID().slice(0, 8)}`,
        newRunId,
        tc.code,
        tc.category,
        tc.title,
        tc.agent_type,
        tc.priority,
        tc.steps_json,
        tc.expected,
        tc.depends_on_json ?? "[]",
        tc.requirement_ids_json ?? "[]",
        tc.requires_destructive ?? 0,
        tc.target_route ?? null
      );
    }
  })();

  return {
    run: params.db.getRun(newRunId)!,
    testCases: params.db.listTestCases(newRunId),
    preview,
  };
}
