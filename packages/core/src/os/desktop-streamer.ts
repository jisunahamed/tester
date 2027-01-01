import type { BrowserSessionInfo } from "@torve-qa/shared";
import type { WsHub } from "../ws/hub";
import type { OsDesktopDriver } from "./types";

export type DesktopStreamMode = "grid" | "focus";

const PROFILES: Record<
  DesktopStreamMode,
  { maxWidth: number; quality: number; intervalMs: number }
> = {
  grid: { maxWidth: 480, quality: 50, intervalMs: 350 },
  focus: { maxWidth: 1280, quality: 75, intervalMs: 120 },
};

export interface DesktopStreamerMeta {
  sessionId: string;
  runId: string;
  agentId: string;
  agentName: string;
  color: string;
  windowTitle?: string;
}

export class DesktopStreamer {
  private mode: DesktopStreamMode = "grid";
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private capturing = false;
  private width = 1280;
  private height = 720;
  private statusText = "desktop preview";

  constructor(
    private readonly driver: OsDesktopDriver,
    private readonly hub: WsHub | undefined,
    private readonly meta: DesktopStreamerMeta
  ) {}

  getSessionInfo(): BrowserSessionInfo {
    return {
      sessionId: this.meta.sessionId,
      runId: this.meta.runId,
      agentId: this.meta.agentId,
      agentName: this.meta.agentName,
      color: this.meta.color,
      url: this.meta.windowTitle
        ? `os://${this.meta.windowTitle}`
        : `os://desktop (${this.driver.kind})`,
      statusText: this.statusText,
      viewport: { width: this.width, height: this.height },
      mode: this.mode,
      consoleErrorCount: 0,
      networkErrorCount: 0,
      sessionKind: "os_desktop",
    };
  }

  getMode(): DesktopStreamMode {
    return this.mode;
  }

  isRunning(): boolean {
    return this.running;
  }

  setMode(mode: DesktopStreamMode): void {
    this.mode = mode;
  }

  setStatus(text: string): void {
    this.statusText = text;
  }

  private scheduleNext(): void {
    if (!this.running) return;
    const profile = PROFILES[this.mode];
    this.timer = setTimeout(() => {
      void this.tick();
    }, profile.intervalMs);
  }

  private async tick(): Promise<void> {
    if (!this.running || this.capturing) return;
    if (this.hub && this.hub.size > 0) {
      this.capturing = true;
      try {
        const profile = PROFILES[this.mode];
        const frame = await this.driver.captureScreen({
          windowTitle: this.meta.windowTitle,
          maxWidth: profile.maxWidth,
          quality: profile.quality,
        });
        this.width = frame.width;
        this.height = frame.height;
        const ts = new Date().toISOString();
        this.hub.broadcast({
          type: "browser:frame",
          timestamp: ts,
          payload: {
            runId: this.meta.runId,
            sessionId: this.meta.sessionId,
            agentId: this.meta.agentId,
            agentName: this.meta.agentName,
            color: this.meta.color,
            mode: this.mode,
            width: frame.width,
            height: frame.height,
            url: this.meta.windowTitle
              ? `os://${this.meta.windowTitle}`
              : `os://desktop`,
            statusText: this.statusText,
            mimeType: "image/jpeg",
            dataBase64: frame.dataBase64,
            timestamp: ts,
            sessionKind: "os_desktop",
          },
        });
      } catch (err) {
        this.statusText = `capture err: ${
          err instanceof Error ? err.message : String(err)
        }`;
      } finally {
        this.capturing = false;
      }
    }
    this.scheduleNext();
  }

  start(mode: DesktopStreamMode = "grid"): void {
    if (this.running) return;
    this.mode = mode;
    this.running = true;
    const ts = new Date().toISOString();
    this.hub?.broadcast({
      type: "agent:spawned",
      timestamp: ts,
      payload: {
        runId: this.meta.runId,
        sessionId: this.meta.sessionId,
        agentId: this.meta.agentId,
        agentName: this.meta.agentName,
        agentType: "os_desktop",
        color: this.meta.color,
        url: `os://desktop (${this.driver.kind})`,
        sessionKind: "os_desktop",
      },
    });
    void this.tick();
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const ts = new Date().toISOString();
    this.hub?.broadcast({
      type: "agent:closed",
      timestamp: ts,
      payload: {
        runId: this.meta.runId,
        sessionId: this.meta.sessionId,
        agentId: this.meta.agentId,
        reason: "stopped",
        timestamp: ts,
      },
    });
  }
}
