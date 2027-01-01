import type {
  CloudSandboxSettings,
  OsDesktopSnapshot,
  OsHealth,
  OsUiElement,
  OsWindowInfo,
} from "@torve-qa/shared";
import {
  formatCompactOsUiText,
  type CaptureScreenOptions,
  type CaptureScreenResult,
  type OsDesktopDriver,
} from "../types";
import type {
  DesktopSandboxProvider,
  DesktopSandboxSession,
  GuestExecResult,
  InstalledAppEntry,
  SandboxProvisionOptions,
} from "./types";

export class CloudDesktopSandboxProvider implements DesktopSandboxProvider {
  readonly kind = "cloud_desktop" as const;
  private readonly baseUrl: string;
  private readonly apiKey?: string;

  constructor(private readonly settings: CloudSandboxSettings) {
    this.baseUrl = settings.baseUrl.replace(/\/+$/, "");
    this.apiKey = settings.apiKey;
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { "Content-Type": "application/json" };
    if (this.apiKey?.trim()) {
      h.Authorization = `Bearer ${this.apiKey.trim()}`;
    }
    return h;
  }

  async isAvailable(): Promise<boolean> {
    return Boolean(this.baseUrl);
  }

  async provision(opts: SandboxProvisionOptions): Promise<DesktopSandboxSession> {
    const res = await fetch(`${this.baseUrl}/sandboxes`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({
        runId: opts.runId,
        testCaseId: opts.testCaseId,
        installerPath: opts.installerPath,
        timeoutSec: opts.timeoutSec ?? this.settings.timeoutSec ?? 300,
      }),
    });
    if (!res.ok) {
      throw new Error(`Cloud sandbox provision failed: HTTP ${res.status}`);
    }
    const created = (await res.json()) as { id: string };
    const sandboxId = created.id;
    const headers = this.headers();
    const baseUrl = this.baseUrl;

    const driver: OsDesktopDriver = {
      kind: "rust_native",
      async health(): Promise<OsHealth> {
        return {
          available: true,
          driver: "rust_native",
          platform: "cloud",
          rustBridgeConnected: true,
          windowCount: 1,
        };
      },
      async listWindows(): Promise<OsWindowInfo[]> {
        return [];
      },
      async captureScreen(o?: CaptureScreenOptions): Promise<CaptureScreenResult> {
        const r = await fetch(`${baseUrl}/sandboxes/${sandboxId}/screen`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            windowTitle: o?.windowTitle,
            maxWidth: o?.maxWidth ?? 1280,
            quality: o?.quality ?? 75,
          }),
        });
        if (!r.ok) throw new Error(`Cloud screen capture failed: HTTP ${r.status}`);
        return (await r.json()) as CaptureScreenResult;
      },
      async getUiTree(o?: {
        windowTitle?: string;
        maxElements?: number;
      }): Promise<OsDesktopSnapshot> {
        const r = await fetch(`${baseUrl}/sandboxes/${sandboxId}/ui-tree`, {
          method: "POST",
          headers,
          body: JSON.stringify(o ?? {}),
        });
        if (!r.ok) throw new Error(`Cloud ui-tree failed: HTTP ${r.status}`);
        const data = (await r.json()) as {
          screenWidth?: number;
          screenHeight?: number;
          elements?: OsUiElement[];
        };
        const elements = data.elements ?? [];
        return {
          driver: "rust_native",
          screenWidth: data.screenWidth ?? 1280,
          screenHeight: data.screenHeight ?? 720,
          elements,
          compactUiText: formatCompactOsUiText(elements),
          timestamp: new Date().toISOString(),
        };
      },
      async clickAt(x, y, o) {
        const r = await fetch(`${baseUrl}/sandboxes/${sandboxId}/input`, {
          method: "POST",
          headers,
          body: JSON.stringify({ action: "click", x, y, ...o }),
        });
        return { ok: r.ok };
      },
      async typeText(text) {
        const r = await fetch(`${baseUrl}/sandboxes/${sandboxId}/input`, {
          method: "POST",
          headers,
          body: JSON.stringify({ action: "type", text }),
        });
        return { ok: r.ok };
      },
      async pressKey(key) {
        const r = await fetch(`${baseUrl}/sandboxes/${sandboxId}/input`, {
          method: "POST",
          headers,
          body: JSON.stringify({ action: "key", key }),
        });
        return { ok: r.ok };
      },
      async scroll(x, y, deltaY) {
        const r = await fetch(`${baseUrl}/sandboxes/${sandboxId}/input`, {
          method: "POST",
          headers,
          body: JSON.stringify({ action: "scroll", x, y, deltaY }),
        });
        return { ok: r.ok };
      },
    };

    return {
      id: sandboxId,
      kind: "cloud_desktop",
      driver,
      async execGuestCommand(command: string, o?: { timeoutMs?: number }): Promise<GuestExecResult> {
        const r = await fetch(`${baseUrl}/sandboxes/${sandboxId}/exec`, {
          method: "POST",
          headers,
          body: JSON.stringify({ command, timeoutMs: o?.timeoutMs ?? 30_000 }),
        });
        if (!r.ok) {
          return {
            exitCode: 1,
            stdout: "",
            stderr: `Cloud exec HTTP ${r.status}`,
            timedOut: false,
          };
        }
        return (await r.json()) as GuestExecResult;
      },
      async listInstalledApps(): Promise<InstalledAppEntry[]> {
        const r = await fetch(`${baseUrl}/sandboxes/${sandboxId}/exec`, {
          method: "POST",
          headers,
          body: JSON.stringify({ command: "__torve_list_apps__" }),
        });
        if (!r.ok) return [];
        const data = (await r.json()) as { apps?: InstalledAppEntry[] };
        return Array.isArray(data.apps) ? data.apps : [];
      },
      async pathExists(guestPath: string): Promise<boolean> {
        const r = await fetch(`${baseUrl}/sandboxes/${sandboxId}/exec`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            command: `__torve_path_exists__:${guestPath}`,
          }),
        });
        if (!r.ok) return false;
        const data = (await r.json()) as { exists?: boolean };
        return Boolean(data.exists);
      },
      async destroy(): Promise<void> {
        await fetch(`${baseUrl}/sandboxes/${sandboxId}`, {
          method: "DELETE",
          headers,
        }).catch(() => {});
      },
    };
  }
}
