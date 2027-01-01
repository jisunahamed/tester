import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { WindowsPowerShellOsDriver } from "../windows-powershell-driver";
import { WINDOWS_SANDBOX_EXE } from "./capabilities";
import type {
  DesktopSandboxProvider,
  DesktopSandboxSession,
  GuestExecResult,
  InstalledAppEntry,
  SandboxProvisionOptions,
} from "./types";
import { buildGuestAgentScript, generateWsbXml } from "./wsb-generator";

async function waitForFile(filePath: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(filePath)) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

export class WindowsSandboxProvider implements DesktopSandboxProvider {
  readonly kind = "windows_sandbox" as const;

  async isAvailable(): Promise<boolean> {
    return process.platform === "win32" && existsSync(WINDOWS_SANDBOX_EXE);
  }

  async provision(opts: SandboxProvisionOptions): Promise<DesktopSandboxSession> {
    const id = `wsb_${randomUUID().slice(0, 8)}`;
    const stagingDir = join(opts.dataDir, "sandboxes", `${opts.runId}-${opts.testCaseId}-${id}`);
    const ipcDir = join(stagingDir, "ipc");
    mkdirSync(ipcDir, { recursive: true });

    const guestStaging = "C:\\Users\\WDAGUtilityAccount\\Desktop\\torve-sandbox";
    const guestScript = buildGuestAgentScript(guestStaging);
    writeFileSync(join(stagingDir, "guest-agent.ps1"), guestScript, "utf8");

    const wsbXml = generateWsbXml({
      hostStagingDir: stagingDir,
      guestStagingDir: guestStaging,
      installerHostDir: opts.installerPath
        ? dirname(opts.installerPath)
        : undefined,
      networking: opts.networking ?? false,
      memoryMb: opts.memoryMb ?? 4096,
      logonCommand: `powershell.exe -NoProfile -ExecutionPolicy Bypass -File "${guestStaging}\\guest-agent.ps1"`,
    });
    const wsbPath = join(stagingDir, "config.wsb");
    writeFileSync(wsbPath, wsbXml, "utf8");

    const proc = Bun.spawn([WINDOWS_SANDBOX_EXE, wsbPath], {
      stdout: "ignore",
      stderr: "ignore",
      stdin: "ignore",
    });

    const ready = await waitForFile(
      join(ipcDir, "ready.json"),
      (opts.timeoutSec ?? 45) * 1000
    );
    if (!ready) {
      try {
        proc.kill();
      } catch {}
      try {
        rmSync(stagingDir, { recursive: true, force: true });
      } catch {}
      throw new Error(
        `Windows Sandbox failed to emit IPC ready.json within ${opts.timeoutSec ?? 45}s.`
      );
    }

    const sendIpc = async <T>(
      op: string,
      payload: Record<string, unknown>,
      timeoutMs = 30_000
    ): Promise<T> => {
      const reqId = randomUUID().slice(0, 10);
      const reqPath = join(ipcDir, `req-${reqId}.json`);
      const resPath = join(ipcDir, `res-${reqId}.json`);
      writeFileSync(reqPath, JSON.stringify({ id: reqId, op, ...payload }), "utf8");
      const ok = await waitForFile(resPath, timeoutMs);
      if (!ok) {
        throw new Error(`Windows Sandbox IPC timeout on op "${op}"`);
      }
      const data = JSON.parse(readFileSync(resPath, "utf8")) as T;
      try {
        rmSync(resPath, { force: true });
      } catch {}
      return data;
    };

    const driver = new WindowsPowerShellOsDriver({ allowInput: true });

    return {
      id,
      kind: "windows_sandbox",
      driver,
      async execGuestCommand(command: string, o?: { timeoutMs?: number }): Promise<GuestExecResult> {
        try {
          const r = await sendIpc<{
            exitCode?: number;
            stdout?: string;
            stderr?: string;
          }>("exec", { command }, o?.timeoutMs ?? 60_000);
          return {
            exitCode: r.exitCode ?? 0,
            stdout: r.stdout ?? "",
            stderr: r.stderr ?? "",
            timedOut: false,
          };
        } catch (err) {
          return {
            exitCode: -1,
            stdout: "",
            stderr: err instanceof Error ? err.message : String(err),
            timedOut: true,
          };
        }
      },
      async listInstalledApps(): Promise<InstalledAppEntry[]> {
        const r = await sendIpc<{ apps?: InstalledAppEntry[] }>(
          "installedApps",
          {}
        );
        return Array.isArray(r.apps) ? r.apps : [];
      },
      async pathExists(guestPath: string): Promise<boolean> {
        const r = await sendIpc<{ exists?: boolean }>("pathExists", {
          path: guestPath,
        });
        return Boolean(r.exists);
      },
      async destroy(): Promise<void> {
        try {
          proc.kill();
        } catch {}
        try {
          rmSync(stagingDir, { recursive: true, force: true });
        } catch {}
      },
    };
  }
}
