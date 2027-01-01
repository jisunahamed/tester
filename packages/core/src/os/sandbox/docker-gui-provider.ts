import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { WindowsPowerShellOsDriver } from "../windows-powershell-driver";
import type {
  DesktopSandboxProvider,
  DesktopSandboxSession,
  GuestExecResult,
  InstalledAppEntry,
  SandboxProvisionOptions,
} from "./types";

export class DockerGuiSandboxProvider implements DesktopSandboxProvider {
  readonly kind = "docker_gui" as const;

  constructor(private readonly image = "ubuntu:22.04") {}

  async isAvailable(): Promise<boolean> {
    try {
      const proc = Bun.spawn(["docker", "--version"], {
        stdout: "ignore",
        stderr: "ignore",
        stdin: "ignore",
      });
      return (await proc.exited) === 0;
    } catch {
      return false;
    }
  }

  async provision(opts: SandboxProvisionOptions): Promise<DesktopSandboxSession> {
    const id = `torve-gui-${randomUUID().slice(0, 8)}`;
    const args = ["run", "-d", "--rm", "--name", id];
    if (opts.installerPath) {
      args.push("-v", `${dirname(opts.installerPath)}:/installer:ro`);
    }
    args.push(this.image, "sleep", "300");

    const proc = Bun.spawn(["docker", ...args], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const code = await proc.exited;
    if (code !== 0) {
      const err = await new Response(proc.stderr).text();
      throw new Error(`Docker GUI container failed to start: ${err}`);
    }

    const driver = new WindowsPowerShellOsDriver({ allowInput: false });

    return {
      id,
      kind: "docker_gui",
      driver,
      async execGuestCommand(command: string): Promise<GuestExecResult> {
        const p = Bun.spawn(["docker", "exec", id, "sh", "-c", command], {
          stdout: "pipe",
          stderr: "pipe",
        });
        const [stdout, stderr, exitCode] = await Promise.all([
          new Response(p.stdout).text(),
          new Response(p.stderr).text(),
          p.exited,
        ]);
        return { exitCode, stdout, stderr, timedOut: false };
      },
      async listInstalledApps(): Promise<InstalledAppEntry[]> {
        return [];
      },
      async pathExists(guestPath: string): Promise<boolean> {
        const p = Bun.spawn(
          ["docker", "exec", id, "test", "-e", guestPath],
          { stdout: "ignore", stderr: "ignore" }
        );
        return (await p.exited) === 0;
      },
      async destroy(): Promise<void> {
        const p = Bun.spawn(["docker", "rm", "-f", id], {
          stdout: "ignore",
          stderr: "ignore",
        });
        await p.exited.catch(() => {});
      },
    };
  }
}
