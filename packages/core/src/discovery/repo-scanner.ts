import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { join, relative } from "node:path";
import type {
  DiscoveredRoute,
  DiscoveredTable,
  TargetType,
} from "@torve-qa/shared";

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  ".turbo",
  "coverage",
  "target",
  ".torve-qa",
]);

export interface RepoScanResult {
  fingerprintHash: string;
  stacks: string[];
  detectedTargetType: TargetType;
  routes: DiscoveredRoute[];
  apiEndpoints: DiscoveredRoute[];
  dbTables: DiscoveredTable[];
  fileCount: number;
}

function walkFiles(root: string, maxFiles = 2500): string[] {
  const results: string[] = [];
  const stack: string[] = [root];

  while (stack.length > 0 && results.length < maxFiles) {
    const dir = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (results.length >= maxFiles) break;
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) {
          stack.push(join(dir, entry.name));
        }
      } else if (entry.isFile()) {
        results.push(join(dir, entry.name));
      }
    }
  }

  return results;
}

export function computeRepoFingerprint(repoPath: string, files: string[]): string {
  const hash = createHash("sha256");
  hash.update(repoPath.toLowerCase());

  try {
    const head = execSync("git rev-parse HEAD", {
      cwd: repoPath,
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2000,
    })
      .toString()
      .trim();
    const status = execSync("git status --porcelain", {
      cwd: repoPath,
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2000,
    })
      .toString()
      .trim();
    hash.update(`git:${head}:${status}`);
    return hash.digest("hex").slice(0, 24);
  } catch {
    // Fallback: file count + latest mtime across sampled files
    let latestMtime = 0;
    for (const f of files.slice(0, 200)) {
      try {
        const m = statSync(f).mtimeMs;
        if (m > latestMtime) latestMtime = m;
      } catch {
        // ignore
      }
    }
    hash.update(`fs:${files.length}:${Math.round(latestMtime)}`);
    return hash.digest("hex").slice(0, 24);
  }
}

function normalizePosix(p: string): string {
  return p.replace(/\\/g, "/");
}

function toNextRoute(relPath: string): string {
  const withoutApp = relPath
    .replace(/^.*?(?:src\/)?app\//, "")
    .replace(/\/?page\.(tsx|ts|jsx|js|mdx)$/, "");
  const segments = withoutApp
    .split("/")
    .filter((s) => s && !/^\(.*\)$/.test(s));
  return segments.length === 0 ? "/" : `/${segments.join("/")}`;
}

function toNextApiRoute(relPath: string): string {
  const withoutApp = relPath
    .replace(/^.*?(?:src\/)?app\//, "")
    .replace(/\/?route\.(ts|js|tsx|jsx)$/, "");
  const segments = withoutApp
    .split("/")
    .filter((s) => s && !/^\(.*\)$/.test(s));
  return `/${segments.join("/")}`;
}

function toPagesRoute(relPath: string): string {
  const clean = relPath
    .replace(/^.*?(?:src\/)?pages\//, "")
    .replace(/\.(tsx|ts|jsx|js)$/, "")
    .replace(/\/index$/, "")
    .replace(/^index$/, "");
  return clean ? `/${clean}` : "/";
}

function detectStacksFromPackageJson(
  pkgPath: string,
  stacks: Set<string>,
  hasBin: { value: boolean }
): void {
  try {
    const raw = readFileSync(pkgPath, "utf8");
    const pkg = JSON.parse(raw) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      bin?: unknown;
    };
    if (pkg.bin) hasBin.value = true;
    const allDeps = {
      ...(pkg.dependencies ?? {}),
      ...(pkg.devDependencies ?? {}),
    };
    const checks: Array<[string, string]> = [
      ["next", "Next.js"],
      ["react", "React"],
      ["vite", "Vite"],
      ["typescript", "TypeScript"],
      ["express", "Express"],
      ["hono", "Hono"],
      ["@supabase/supabase-js", "Supabase"],
      ["prisma", "Prisma"],
      ["@prisma/client", "Prisma"],
      ["drizzle-orm", "Drizzle"],
      ["tailwindcss", "Tailwind"],
      ["electron", "Electron"],
      ["@tauri-apps/api", "Tauri"],
      ["@tauri-apps/cli", "Tauri"],
    ];
    for (const [dep, label] of checks) {
      if (dep in allDeps) {
        stacks.add(label);
      }
    }
  } catch {
    // ignore malformed package.json
  }
}

function parseSqlTables(content: string, relFile: string): DiscoveredTable[] {
  const tables: DiscoveredTable[] = [];
  const rlsEnabled = new Set<string>();
  const policyTables = new Set<string>();

  const rlsRegex =
    /ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:public\.)?["'`]?(\w+)["'`]?\s+ENABLE\s+ROW\s+LEVEL\s+SECURITY/gi;
  let m: RegExpExecArray | null;
  while ((m = rlsRegex.exec(content)) !== null) {
    rlsEnabled.add(m[1].toLowerCase());
  }

  const policyRegex =
    /CREATE\s+POLICY\s+["'`]?[^"'`]+["'`]?\s+ON\s+(?:public\.)?["'`]?(\w+)["'`]?/gi;
  while ((m = policyRegex.exec(content)) !== null) {
    policyTables.add(m[1].toLowerCase());
  }

  const tableRegex =
    /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?["'`]?(\w+)["'`]?\s*\(([\s\S]*?)\)\s*;/gi;
  while ((m = tableRegex.exec(content)) !== null) {
    const name = m[1];
    const body = m[2];
    const columns: string[] = [];
    for (const line of body.split(/\r?\n/)) {
      const trimmed = line.trim().replace(/,$/, "");
      if (
        !trimmed ||
        trimmed.startsWith("--") ||
        /^(PRIMARY|FOREIGN|UNIQUE|CHECK|CONSTRAINT)\b/i.test(trimmed)
      ) {
        continue;
      }
      const colMatch = trimmed.match(/^["'`]?(\w+)["'`]?\s+/);
      if (colMatch) {
        columns.push(colMatch[1]);
      }
    }
    const lower = name.toLowerCase();
    tables.push({
      name,
      columns: columns.slice(0, 30),
      hasRlsHint: rlsEnabled.has(lower) || policyTables.has(lower),
      sourceFile: relFile,
    });
  }

  return tables;
}

function parsePrismaTables(content: string, relFile: string): DiscoveredTable[] {
  const tables: DiscoveredTable[] = [];
  const modelRegex = /model\s+(\w+)\s*\{([\s\S]*?)\}/g;
  let m: RegExpExecArray | null;
  while ((m = modelRegex.exec(content)) !== null) {
    const name = m[1];
    const body = m[2];
    const columns: string[] = [];
    for (const line of body.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("@@")) {
        continue;
      }
      const colMatch = trimmed.match(/^(\w+)\s+/);
      if (colMatch) {
        columns.push(colMatch[1]);
      }
    }
    tables.push({
      name,
      columns: columns.slice(0, 30),
      hasRlsHint: false,
      sourceFile: relFile,
    });
  }
  return tables;
}

function extractRegexApiRoutes(
  content: string,
  relFile: string,
  out: DiscoveredRoute[]
): void {
  // Express / Hono: app.get('/foo'), router.post("/bar")
  const jsRouteRegex =
    /\b(?:app|router|server)\.(get|post|put|patch|delete)\(\s*["'`](\/[^"'`]*)["'`]/gi;
  let m: RegExpExecArray | null;
  while ((m = jsRouteRegex.exec(content)) !== null) {
    out.push({
      path: m[2],
      method: m[1].toUpperCase(),
      source: "repo",
      filePath: relFile,
    });
  }

  // FastAPI: @app.get("/items")
  const pyRouteRegex =
    /@(?:app|router)\.(get|post|put|patch|delete)\(\s*["'](\/[^"']*)["']/gi;
  while ((m = pyRouteRegex.exec(content)) !== null) {
    out.push({
      path: m[2],
      method: m[1].toUpperCase(),
      source: "repo",
      filePath: relFile,
    });
  }
}

export function scanRepository(repoPath: string): RepoScanResult {
  const files = walkFiles(repoPath);
  const fingerprintHash = computeRepoFingerprint(repoPath, files);
  const stacks = new Set<string>();
  const routes: DiscoveredRoute[] = [];
  const apiEndpoints: DiscoveredRoute[] = [];
  const dbTables: DiscoveredTable[] = [];
  const hasBin = { value: false };
  let isChromeExtension = false;

  if (existsSync(join(repoPath, "supabase"))) {
    stacks.add("Supabase");
  }
  if (existsSync(join(repoPath, "prisma"))) {
    stacks.add("Prisma");
  }

  for (const absPath of files) {
    const rel = normalizePosix(relative(repoPath, absPath));
    const lower = rel.toLowerCase();

    if (lower.endsWith("package.json") && !lower.includes("/fixtures/")) {
      detectStacksFromPackageJson(absPath, stacks, hasBin);
    } else if (lower.endsWith("pyproject.toml")) {
      try {
        const content = readFileSync(absPath, "utf8");
        if (/fastapi/i.test(content)) stacks.add("FastAPI");
      } catch {
        // ignore
      }
    } else if (lower.endsWith("tauri.conf.json")) {
      stacks.add("Tauri");
    } else if (lower.endsWith("manifest.json")) {
      try {
        const m = JSON.parse(readFileSync(absPath, "utf8")) as {
          manifest_version?: number;
        };
        if (m.manifest_version === 2 || m.manifest_version === 3) {
          stacks.add("Chrome Extension");
          isChromeExtension = true;
        }
      } catch {
        // ignore
      }
    } else if (lower.endsWith("cargo.toml")) {
      stacks.add("Rust");
    }

    // Next.js App Router pages
    if (/(?:^|\/)app\/.*page\.(tsx|ts|jsx|js|mdx)$/i.test(rel)) {
      routes.push({
        path: toNextRoute(rel),
        source: "repo",
        filePath: rel,
      });
    }
    // Next.js App Router API routes
    else if (/(?:^|\/)app\/api\/.*route\.(ts|js|tsx|jsx)$/i.test(rel)) {
      apiEndpoints.push({
        path: toNextApiRoute(rel),
        source: "repo",
        filePath: rel,
      });
    }
    // Next.js Pages Router
    else if (
      /(?:^|\/)pages\/(?!_app|_document|_error).*\.(tsx|ts|jsx|js)$/i.test(rel)
    ) {
      if (/\/pages\/api\//i.test(rel)) {
        apiEndpoints.push({
          path: toPagesRoute(rel),
          source: "repo",
          filePath: rel,
        });
      } else {
        routes.push({
          path: toPagesRoute(rel),
          source: "repo",
          filePath: rel,
        });
      }
    }

    // SQL migrations
    if (/\.sql$/i.test(rel) && (lower.includes("migration") || lower.includes("supabase") || lower.includes("schema"))) {
      try {
        const sql = readFileSync(absPath, "utf8");
        dbTables.push(...parseSqlTables(sql, rel));
      } catch {
        // ignore
      }
    }

    // Prisma schema
    if (lower.endsWith("schema.prisma")) {
      try {
        const schema = readFileSync(absPath, "utf8");
        dbTables.push(...parsePrismaTables(schema, rel));
      } catch {
        // ignore
      }
    }

    // Express / Hono / FastAPI route regexes on likely server files
    if (
      /\.(ts|js|tsx|jsx|py)$/i.test(rel) &&
      (lower.includes("route") ||
        lower.includes("server") ||
        lower.includes("api") ||
        lower.includes("app.") ||
        lower.includes("main."))
    ) {
      try {
        const content = readFileSync(absPath, "utf8");
        if (content.length <= 200_000) {
          extractRegexApiRoutes(content, rel, apiEndpoints);
        }
      } catch {
        // ignore
      }
    }
  }

  // Deduplicate routes & API endpoints
  const seenRoutes = new Set<string>();
  const dedupedRoutes = routes.filter((r) => {
    const key = `${r.method ?? ""}:${r.path}`;
    if (seenRoutes.has(key)) return false;
    seenRoutes.add(key);
    return true;
  });

  const seenApi = new Set<string>();
  const dedupedApi = apiEndpoints.filter((r) => {
    const key = `${r.method ?? ""}:${r.path}`;
    if (seenApi.has(key)) return false;
    seenApi.add(key);
    return true;
  });

  let detectedTargetType: TargetType = "web";
  if (isChromeExtension) {
    detectedTargetType = "extension";
  } else if (stacks.has("Tauri") || stacks.has("Electron")) {
    detectedTargetType = "desktop";
  } else if (hasBin.value && dedupedRoutes.length === 0) {
    detectedTargetType = "cli";
  } else if (
    dedupedRoutes.length === 0 &&
    dedupedApi.length > 0 &&
    !stacks.has("React") &&
    !stacks.has("Next.js") &&
    !stacks.has("Vite")
  ) {
    detectedTargetType = "api";
  }

  return {
    fingerprintHash,
    stacks: Array.from(stacks).sort(),
    detectedTargetType,
    routes: dedupedRoutes.slice(0, 100),
    apiEndpoints: dedupedApi.slice(0, 120),
    dbTables: dbTables.slice(0, 80),
    fileCount: files.length,
  };
}
