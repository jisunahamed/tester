import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const dryRun = process.argv.includes("--dry-run");
const rootDir = resolve(import.meta.dir, "..");
const tauriConfPath = resolve(rootDir, "apps", "desktop", "src-tauri", "tauri.conf.json");

console.log(`[Torve QA Package] mode=${dryRun ? "dry-run" : "build"}`);

// 1. Validate tauri.conf.json
if (!existsSync(tauriConfPath)) {
  console.error("[FAIL] Missing apps/desktop/src-tauri/tauri.conf.json");
  process.exit(1);
}
const conf = JSON.parse(readFileSync(tauriConfPath, "utf8")) as {
  productName?: string;
  identifier?: string;
  version?: string;
  build?: { frontendDist?: string };
  bundle?: { targets?: string[] };
};
console.log(
  `[OK] Tauri config valid: ${conf.productName} (${conf.identifier}) v${conf.version} targets=${(conf.bundle?.targets ?? []).join(",")}`
);

// 2. Run typecheck
console.log("[STEP] Running typecheck...");
const tc = Bun.spawnSync(["bun", "run", "typecheck"], {
  cwd: rootDir,
  stdout: "inherit",
  stderr: "inherit",
});
if (tc.exitCode !== 0) {
  console.error("[FAIL] typecheck failed.");
  process.exit(1);
}
console.log("[OK] typecheck passed.");

// 3. Build UI
console.log("[STEP] Running build:ui...");
const build = Bun.spawnSync(["bun", "run", "build:ui"], {
  cwd: rootDir,
  stdout: "inherit",
  stderr: "inherit",
});
if (build.exitCode !== 0) {
  console.error("[FAIL] build:ui failed.");
  process.exit(1);
}
console.log("[OK] build:ui passed.");

// 4. Verify frontendDist exists
const distIndex = resolve(rootDir, "apps", "desktop", "dist", "index.html");
if (!existsSync(distIndex)) {
  console.error("[FAIL] Built frontendDist index.html missing.");
  process.exit(1);
}
console.log(`[OK] frontendDist verified: ${distIndex}`);

// 5. Check rustc/cargo
const checkTool = (cmd: string) => {
  try {
    const r = Bun.spawnSync([cmd, "--version"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    return r.exitCode === 0 ? new TextDecoder().decode(r.stdout).trim() : null;
  } catch {
    return null;
  }
};

const rustc = checkTool("rustc");
const cargo = checkTool("cargo");
if (!rustc || !cargo) {
  console.log(
    "[WARN] rustc/cargo not installed. To build native Windows .exe/.msi installers, install Rust from https://rustup.rs and re-run `bun run package:windows`."
  );
  if (dryRun) {
    console.log("[OK] Dry-run completed cleanly (Rust toolchain optional for dry-run).");
    process.exit(0);
  }
  process.exit(1);
}

console.log(`[OK] Rust toolchain found: ${rustc} | ${cargo}`);
if (dryRun) {
  console.log("[OK] Dry-run completed cleanly — ready for native Tauri build.");
  process.exit(0);
}

console.log("[STEP] Running Tauri Windows build...");
const tauri = Bun.spawnSync(["bun", "run", "--cwd", "apps/desktop", "tauri", "build"], {
  cwd: rootDir,
  stdout: "inherit",
  stderr: "inherit",
});
process.exit(tauri.exitCode);
