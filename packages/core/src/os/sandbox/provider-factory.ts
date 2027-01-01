import { randomUUID } from "node:crypto";
import type { DesktopSandboxKind } from "@torve-qa/shared";
import type { DbContext } from "../../db/client";
import { resolveOsDesktopDriver } from "../driver-factory";
import {
  detectSandboxCapabilities,
  getCloudSandboxSettings,
} from "./capabilities";
import { CloudDesktopSandboxProvider } from "./cloud-desktop-provider";
import { DockerGuiSandboxProvider } from "./docker-gui-provider";
import type {
  DesktopSandboxProvider,
  DesktopSandboxSession,
} from "./types";
import { WindowsSandboxProvider } from "./windows-sandbox-provider";

export class HostReadonlySandboxProvider implements DesktopSandboxProvider {
  readonly kind = "host_readonly" as const;

  async isAvailable(): Promise<boolean> {
    return true;
  }

  async provision(): Promise<DesktopSandboxSession> {
    const driver = await resolveOsDesktopDriver({ allowInput: false });
    return {
      id: `host_${randomUUID().slice(0, 8)}`,
      kind: "host_readonly",
      driver,
      async execGuestCommand() {
        return {
          exitCode: 1,
          stdout: "",
          stderr: "Execution disabled in host_readonly sandbox mode.",
          timedOut: false,
        };
      },
      async listInstalledApps() {
        return [];
      },
      async pathExists() {
        return false;
      },
      async destroy() {
        // nothing to destroy
      },
    };
  }
}

export async function resolveDesktopSandboxProvider(options: {
  requestedKind?: DesktopSandboxKind;
  db: DbContext;
  customProvider?: DesktopSandboxProvider;
}): Promise<DesktopSandboxProvider> {
  if (options.customProvider) return options.customProvider;

  const caps = await detectSandboxCapabilities(options.db);
  const chosen =
    !options.requestedKind || options.requestedKind === "auto"
      ? caps.recommended
      : options.requestedKind;

  if (chosen === "windows_sandbox" && caps.windowsSandboxAvailable) {
    return new WindowsSandboxProvider();
  }
  if (chosen === "cloud_desktop") {
    const cloudCfg = getCloudSandboxSettings(options.db);
    if (cloudCfg) return new CloudDesktopSandboxProvider(cloudCfg);
  }
  if (chosen === "docker_gui" && caps.dockerAvailable) {
    return new DockerGuiSandboxProvider();
  }
  return new HostReadonlySandboxProvider();
}
