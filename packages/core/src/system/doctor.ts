import type { DoctorCheckItem, SystemDoctorReport } from "@torve-qa/shared";
import { checkBrowserHealth } from "../browser";
import type { DbContext } from "../db/client";
import { detectSandboxCapabilities } from "../os";

async function probeVersion(cmd: string[]): Promise<string | null> {
  try {
    const proc = Bun.spawn(cmd, {
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
    });
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {}
    }, 3000);
    try {
      const [out, code] = await Promise.all([
        new Response(proc.stdout).text().catch(() => ""),
        proc.exited.catch(() => 1),
      ]);
      if (code === 0 && out.trim()) {
        return out.trim().split(/\r?\n/)[0];
      }
      return null;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

export async function runSystemDoctor(params: {
  db: DbContext;
  version?: string;
}): Promise<SystemDoctorReport> {
  const { db } = params;
  const checks: DoctorCheckItem[] = [];

  // 1. Bun runtime
  checks.push({
    id: "bun",
    label: "Bun Runtime",
    status: "ok",
    detail: `Bun ${Bun.version} (${process.platform}/${process.arch})`,
  });

  // 2. SQLite WAL
  try {
    const tables = db.listTables();
    checks.push({
      id: "sqlite",
      label: "SQLite (bun:sqlite WAL)",
      status: db.isConnected() ? "ok" : "missing",
      detail: db.isConnected()
        ? `Connected · ${tables.length} tables ready`
        : "Database disconnected",
    });
  } catch (err) {
    checks.push({
      id: "sqlite",
      label: "SQLite (bun:sqlite WAL)",
      status: "missing",
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  // 3. Torve API configuration
  const settings = db.getSettings();
  const hasApiKey = Boolean(settings.torve_api_key?.trim());
  const baseUrl = settings.torve_api_base_url?.trim() || "https://api.torveai.com/v1";
  checks.push({
    id: "torve_api",
    label: "Torve AI API",
    status: hasApiKey ? "ok" : "warn",
    detail: hasApiKey ? `Configured (${baseUrl})` : "API key not set yet",
    actionHint: hasApiKey
      ? undefined
      : "Add your Torve API key in Settings to run LLM-powered audits.",
  });

  // 4. Patchright / Browser
  const browser = checkBrowserHealth();
  checks.push({
    id: "patchright_browser",
    label: "Patchright Browser",
    status: browser.ready ? "ok" : "missing",
    detail: browser.ready
      ? `${browser.engine} (${browser.executableSource})`
      : "No Chromium/Edge/Chrome binary found",
    actionHint: browser.ready
      ? undefined
      : "Run: bunx patchright install chromium",
  });

  // 5. Git CLI
  const gitVer = await probeVersion(["git", "--version"]);
  checks.push({
    id: "git",
    label: "Git CLI",
    status: gitVer ? "ok" : "warn",
    detail: gitVer ?? "git not found on PATH",
    actionHint: gitVer
      ? undefined
      : "Install Git to enable Smart Retest & commit tracking.",
  });

  // 6. Desktop Sandbox capabilities
  const caps = await detectSandboxCapabilities(db);
  checks.push({
    id: "desktop_sandbox",
    label: "Desktop Sandbox",
    status:
      caps.windowsSandboxAvailable ||
      caps.dockerAvailable ||
      caps.cloudSandboxConfigured
        ? "ok"
        : "warn",
    detail: `recommended=${caps.recommended} (wsb=${caps.windowsSandboxAvailable}, docker=${caps.dockerAvailable}, cloud=${caps.cloudSandboxConfigured})`,
    actionHint:
      caps.windowsSandboxAvailable ||
      caps.dockerAvailable ||
      caps.cloudSandboxConfigured
        ? undefined
        : "Enable Windows Sandbox, start Docker, or configure a Cloud Sandbox in Settings.",
  });

  // 7. Rust / Tauri toolchain
  const [rustcVer, cargoVer] = await Promise.all([
    probeVersion(["rustc", "--version"]),
    probeVersion(["cargo", "--version"]),
  ]);
  checks.push({
    id: "rust_tauri",
    label: "Rust / Tauri Toolchain",
    status: rustcVer && cargoVer ? "ok" : "warn",
    detail:
      rustcVer && cargoVer ? `${rustcVer} · ${cargoVer}` : "rustc/cargo not installed",
    actionHint:
      rustcVer && cargoVer
        ? undefined
        : "Install via https://rustup.rs for native .exe/.msi packaging and Rust OS bridge.",
  });

  const ok = checks.every((c) => c.status !== "missing");

  return {
    ok,
    platform: process.platform,
    arch: process.arch,
    version: params.version ?? "1.0.0",
    checkedAt: new Date().toISOString(),
    checks,
  };
}
