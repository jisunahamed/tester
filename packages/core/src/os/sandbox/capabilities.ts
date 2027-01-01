import { existsSync } from "node:fs";
import type {
  CloudSandboxSettings,
  DesktopSandboxKind,
  SandboxCapabilities,
} from "@torve-qa/shared";
import type { DbContext } from "../../db/client";

export const CLOUD_SANDBOX_SETTINGS_KEY = "cloud_sandbox_settings";
export const WINDOWS_SANDBOX_EXE = "C:\\Windows\\System32\\WindowsSandbox.exe";

export function getCloudSandboxSettings(
  db: DbContext
): CloudSandboxSettings | null {
  const raw = db.getSettings()[CLOUD_SANDBOX_SETTINGS_KEY];
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as CloudSandboxSettings;
    if (parsed.baseUrl?.trim()) return parsed;
  } catch {
    // ignore invalid json
  }
  return null;
}

async function checkDockerAvailable(): Promise<boolean> {
  try {
    const proc = Bun.spawn(["docker", "--version"], {
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
    });
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {}
    }, 3000);
    const code = await proc.exited.catch(() => 1);
    clearTimeout(timer);
    return code === 0;
  } catch {
    return false;
  }
}

export async function detectSandboxCapabilities(
  db: DbContext
): Promise<SandboxCapabilities> {
  const notes: string[] = [];
  const isWin = process.platform === "win32";
  const windowsSandboxAvailable = isWin && existsSync(WINDOWS_SANDBOX_EXE);
  if (isWin && !windowsSandboxAvailable) {
    notes.push(
      "Windows Sandbox not detected (common on Windows Home or when feature is disabled). Configure Cloud Desktop Sandbox or Docker GUI as fallback."
    );
  }

  const dockerAvailable = await checkDockerAvailable();
  const cloudCfg = getCloudSandboxSettings(db);
  const cloudSandboxConfigured = Boolean(cloudCfg?.baseUrl?.trim());

  let recommended: DesktopSandboxKind = "host_readonly";
  if (windowsSandboxAvailable) {
    recommended = "windows_sandbox";
  } else if (cloudSandboxConfigured) {
    recommended = "cloud_desktop";
  } else if (dockerAvailable) {
    recommended = "docker_gui";
  } else {
    notes.push(
      "No isolated desktop sandbox available; falling back to read-only host preview."
    );
  }

  return {
    platform: process.platform,
    windowsSandboxAvailable,
    windowsSandboxPath: windowsSandboxAvailable
      ? WINDOWS_SANDBOX_EXE
      : undefined,
    dockerAvailable,
    cloudSandboxConfigured,
    recommended,
    notes,
  };
}
