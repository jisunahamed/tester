import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { join, resolve } from "node:path";

const rootDir = resolve(import.meta.dir, "..");
const resourcesDir = resolve(rootDir, "apps", "desktop", "src-tauri", "resources");
const coreOutDir = join(resourcesDir, "core");
const coreNmDir = join(coreOutDir, "node_modules");
const uiOutDir = join(resourcesDir, "ui");
const uiDistDir = resolve(rootDir, "apps", "desktop", "dist");

console.log("[stage:sidecar] Preparing standalone core resources...");

// Clean previous staging directory
if (existsSync(resourcesDir)) {
  rmSync(resourcesDir, { recursive: true, force: true });
}
mkdirSync(coreNmDir, { recursive: true });
mkdirSync(uiOutDir, { recursive: true });

// 1. Copy current Bun runtime binary (bun.exe on Windows)
const bunSrc = process.execPath;
const bunDest = join(
  resourcesDir,
  process.platform === "win32" ? "bun.exe" : "bun"
);
copyFileSync(bunSrc, bunDest);
console.log(
  `[stage:sidecar] Copied Bun runtime (${(statSync(bunDest).size / (1024 * 1024)).toFixed(1)} MB)`
);

// 2. Bundle packages/core/src/index.ts with Patchright marked external
const bundleResult = Bun.spawnSync(
  [
    bunSrc,
    "build",
    resolve(rootDir, "packages", "core", "src", "index.ts"),
    "--target=bun",
    `--outfile=${join(coreOutDir, "server.js")}`,
    "--external",
    "patchright",
    "--external",
    "patchright-core",
  ],
  {
    cwd: rootDir,
    stdout: "inherit",
    stderr: "inherit",
  }
);
if (bundleResult.exitCode !== 0) {
  console.error("[stage:sidecar] Failed to bundle core server.js");
  process.exit(bundleResult.exitCode);
}
console.log(
  `[stage:sidecar] Bundled core/server.js (${(statSync(join(coreOutDir, "server.js")).size / 1024).toFixed(1)} KB)`
);

// 3. Copy patchright & patchright-core into resources/core/node_modules
const findPkg = (name: string): string | null => {
  const candidates = [
    join(rootDir, "node_modules", name),
    join(rootDir, "packages", "core", "node_modules", name),
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
};

for (const pkg of ["patchright", "patchright-core"]) {
  const src = findPkg(pkg);
  if (!src) {
    console.warn(`[stage:sidecar] WARNING: ${pkg} not found in node_modules`);
    continue;
  }
  cpSync(src, join(coreNmDir, pkg), { recursive: true, force: true });
  console.log(`[stage:sidecar] Copied ${pkg} -> resources/core/node_modules/${pkg}`);
}

// 4. Copy built UI dist/ into resources/ui/
if (existsSync(join(uiDistDir, "index.html"))) {
  cpSync(uiDistDir, uiOutDir, { recursive: true, force: true });
  console.log("[stage:sidecar] Copied apps/desktop/dist -> resources/ui");
} else {
  console.warn(
    "[stage:sidecar] WARNING: apps/desktop/dist/index.html missing (run bun run build:ui first)"
  );
}

console.log("[stage:sidecar] Done.");
