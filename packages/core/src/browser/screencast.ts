import type { CDPSession, Page } from "patchright";
import type { WsHub } from "../ws/hub";

export type ScreencastMode = "grid" | "focus";

interface ScreencastProfile {
  quality: number;
  maxWidth: number;
  maxHeight: number;
  everyNthFrame: number;
  minIntervalMs: number;
}

const PROFILES: Record<ScreencastMode, ScreencastProfile> = {
  grid: {
    quality: 52,
    maxWidth: 480,
    maxHeight: 300,
    everyNthFrame: 2,
    minIntervalMs: 220, // ~4.5 FPS
  },
  focus: {
    quality: 80,
    maxWidth: 1280,
    maxHeight: 800,
    everyNthFrame: 1,
    minIntervalMs: 70, // ~14 FPS
  },
};

export interface AdaptiveScreencastMeta {
  runId: string;
  sessionId: string;
  agentId: string;
  agentName: string;
  color: string;
  getStatusText: () => string;
}

export class AdaptiveScreencast {
  private cdp: CDPSession | null = null;
  private mode: ScreencastMode = "grid";
  private running = false;
  private lastSentAt = 0;

  constructor(
    private readonly page: Page,
    private readonly hub: WsHub | undefined,
    private readonly meta: AdaptiveScreencastMeta
  ) {}

  getMode(): ScreencastMode {
    return this.mode;
  }

  isRunning(): boolean {
    return this.running;
  }

  private onFrame = (event: {
    data: string;
    sessionId: number;
    metadata?: { deviceWidth?: number; deviceHeight?: number };
  }) => {
    const cdp = this.cdp;
    // Always ACK immediately so Chromium never stalls the screencast
    if (cdp) {
      void cdp
        .send("Page.screencastFrameAck", { sessionId: event.sessionId })
        .catch(() => {});
    }

    if (!this.hub || this.hub.size === 0) {
      return;
    }

    const now = Date.now();
    const profile = PROFILES[this.mode];
    if (now - this.lastSentAt < profile.minIntervalMs) {
      return;
    }
    this.lastSentAt = now;

    const timestamp = new Date(now).toISOString();
    this.hub.broadcast({
      type: "browser:frame",
      timestamp,
      payload: {
        runId: this.meta.runId,
        sessionId: this.meta.sessionId,
        agentId: this.meta.agentId,
        agentName: this.meta.agentName,
        color: this.meta.color,
        mode: this.mode,
        width: profile.maxWidth,
        height: profile.maxHeight,
        url: this.page.url(),
        statusText: this.meta.getStatusText(),
        mimeType: "image/jpeg",
        dataBase64: event.data,
        timestamp,
      },
    });
  };

  async start(mode: ScreencastMode = this.mode): Promise<void> {
    this.mode = mode;
    if (!this.cdp) {
      this.cdp = await this.page.context().newCDPSession(this.page);
      this.cdp.on("Page.screencastFrame", this.onFrame);
    }

    if (this.running) {
      await this.cdp.send("Page.stopScreencast").catch(() => {});
    }

    const profile = PROFILES[this.mode];
    await this.cdp.send("Page.startScreencast", {
      format: "jpeg",
      quality: profile.quality,
      maxWidth: profile.maxWidth,
      maxHeight: profile.maxHeight,
      everyNthFrame: profile.everyNthFrame,
    });
    this.running = true;
  }

  async setMode(mode: ScreencastMode): Promise<void> {
    if (this.mode === mode && this.running) return;
    this.mode = mode;
    if (this.running) {
      await this.start(mode);
    }
  }

  async stop(): Promise<void> {
    if (!this.cdp) return;
    this.running = false;
    this.cdp.off("Page.screencastFrame", this.onFrame);
    await this.cdp.send("Page.stopScreencast").catch(() => {});
    await this.cdp.detach().catch(() => {});
    this.cdp = null;
  }
}
