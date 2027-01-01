import type {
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
} from "./types";

export class RustBridgeOsDriver implements OsDesktopDriver {
  readonly kind = "rust_native" as const;
  private readonly baseUrl: string;
  private readonly allowInput: boolean;

  constructor(options?: { baseUrl?: string; allowInput?: boolean }) {
    this.baseUrl = (options?.baseUrl ?? "http://127.0.0.1:43115").replace(
      /\/+$/,
      ""
    );
    this.allowInput = options?.allowInput ?? false;
  }

  private async postJson<T>(
    path: string,
    body: Record<string, unknown> = {},
    timeoutMs = 3000
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${this.baseUrl}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`Rust OS bridge HTTP ${res.status}`);
      }
      return (await res.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  async isReachable(): Promise<boolean> {
    try {
      const res = await this.postJson<{ ok?: boolean }>("/health", {}, 450);
      return res.ok === true;
    } catch {
      return false;
    }
  }

  async health(): Promise<OsHealth> {
    try {
      const windows = await this.listWindows();
      return {
        available: true,
        driver: "rust_native",
        platform: process.platform,
        rustBridgeConnected: true,
        windowCount: windows.length,
      };
    } catch (err) {
      return {
        available: false,
        driver: "unsupported",
        platform: process.platform,
        rustBridgeConnected: false,
        windowCount: 0,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async listWindows(): Promise<OsWindowInfo[]> {
    const res = await this.postJson<{
      ok: boolean;
      windows?: OsWindowInfo[];
      error?: string;
    }>("/windows");
    if (!res.ok) throw new Error(res.error ?? "listWindows failed");
    return res.windows ?? [];
  }

  async captureScreen(
    opts?: CaptureScreenOptions
  ): Promise<CaptureScreenResult> {
    const res = await this.postJson<{
      ok: boolean;
      capture?: CaptureScreenResult;
      error?: string;
    }>(
      "/capture",
      {
        windowTitle: opts?.windowTitle,
        maxWidth: opts?.maxWidth ?? 1280,
        quality: opts?.quality ?? 75,
      },
      5000
    );
    if (!res.ok || !res.capture) {
      throw new Error(res.error ?? "captureScreen failed");
    }
    return res.capture;
  }

  async getUiTree(opts?: {
    windowTitle?: string;
    maxElements?: number;
  }): Promise<OsDesktopSnapshot> {
    const res = await this.postJson<{
      ok: boolean;
      elements?: OsUiElement[];
      error?: string;
    }>("/ui-tree", {
      windowTitle: opts?.windowTitle,
      maxElements: opts?.maxElements ?? 120,
    });
    const elements = res.elements ?? [];
    return {
      driver: "rust_native",
      screenWidth: 1920,
      screenHeight: 1080,
      elements,
      compactUiText: formatCompactOsUiText(elements),
      timestamp: new Date().toISOString(),
    };
  }

  async clickAt(
    x: number,
    y: number,
    opts?: { button?: "left" | "right"; doubleClick?: boolean }
  ): Promise<{ ok: boolean; error?: string }> {
    if (!this.allowInput) {
      return {
        ok: false,
        error: "Host desktop input blocked by safety policy (allowInput=false)",
      };
    }
    return this.postJson("/click", {
      x,
      y,
      button: opts?.button ?? "left",
      doubleClick: opts?.doubleClick ?? false,
    });
  }

  async typeText(text: string): Promise<{ ok: boolean; error?: string }> {
    if (!this.allowInput) {
      return {
        ok: false,
        error: "Host desktop input blocked by safety policy (allowInput=false)",
      };
    }
    return this.postJson("/type", { text });
  }

  async pressKey(key: string): Promise<{ ok: boolean; error?: string }> {
    if (!this.allowInput) {
      return {
        ok: false,
        error: "Host desktop input blocked by safety policy (allowInput=false)",
      };
    }
    return this.postJson("/press-key", { key });
  }

  async scroll(
    x: number,
    y: number,
    deltaY: number
  ): Promise<{ ok: boolean; error?: string }> {
    if (!this.allowInput) {
      return {
        ok: false,
        error: "Host desktop input blocked by safety policy (allowInput=false)",
      };
    }
    return this.postJson("/scroll", { x, y, deltaY });
  }
}
