import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { getDb } from "../packages/core/src/db/client";
import { createCoreServer, CORE_VERSION } from "../packages/core/src/server";
import { runSystemDoctor } from "../packages/core/src/system";

const noOpen = process.argv.includes("--no-open");
const rootDir = resolve(import.meta.dir, "..");
const uiDistDir = resolve(rootDir, "apps", "desktop", "dist");
const uiIndex = resolve(uiDistDir, "index.html");

if (!existsSync(uiIndex)) {
  console.log("[Torve QA] Built UI not found — running bun run build:ui ...");
  const build = Bun.spawnSync(["bun", "run", "build:ui"], {
    cwd: rootDir,
    stdout: "inherit",
    stderr: "inherit",
  });
  if (build.exitCode !== 0) {
    console.error("[Torve QA] UI build failed.");
    process.exit(1);
  }
}

const port = Number(process.env.PORT ?? "43110");
const db = getDb();
const core = createCoreServer({
  db,
  port,
  staticUiDir: uiDistDir,
});

const url = `http://127.0.0.1:${core.port}`;
const doctor = await runSystemDoctor({ db, version: CORE_VERSION });
const okCount = doctor.checks.filter((c) => c.status === "ok").length;

console.log(`
╔══════════════════════════════════════════════════════╗
║   TORVE QA v${CORE_VERSION} — Agentic Testing Harness        ║
║   Mission Control: ${url.padEnd(33)}║
║   Doctor Checks:   ${`${okCount}/${doctor.checks.length} OK`.padEnd(33)}║
║   Press Ctrl+C to stop cleanly                       ║
╚══════════════════════════════════════════════════════╝
`);

for (const c of doctor.checks) {
  const badge = c.status === "ok" ? "OK  " : c.status === "warn" ? "WARN" : "MISS";
  console.log(`  [${badge}] ${c.label}: ${c.detail}`);
}

if (!noOpen && process.platform === "win32") {
  try {
    Bun.spawn(["cmd", "/c", "start", "", url], {
      stdout: "ignore",
      stderr: "ignore",
      stdin: "ignore",
    });
  } catch {
    // Non-fatal if browser open fails
  }
}

const shutdown = () => {
  console.log("\n[Torve QA] Shutting down...");
  core.stop();
  db.close();
  process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
