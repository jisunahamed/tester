import { randomUUID } from "node:crypto";
import type { BrowserSessionInfo } from "@torve-qa/shared";
import { chromium, type Browser, type BrowserContext, type Page } from "patchright";
import type { WsHub } from "../ws/hub";
import {
  buildCursorOverlayInitScript,
  pickAgentColor,
} from "./cursor-overlay";
import type { InteractiveElement } from "./dom-tree";
import { resolveBrowserExecutable } from "./launcher";
import { AdaptiveScreencast, type ScreencastMode } from "./screencast";

export interface NetworkErrorRecord {
  method: string;
  url: string;
  status?: number;
  errorText?: string;
  durationMs?: number;
  timestamp: string;
}

export interface CursorActionEvent {
  action: "move" | "click" | "type" | "scroll" | "idle";
  x: number;
  y: number;
  label?: string;
  targetRect?: { x: number; y: number; width: number; height: number };
  url?: string;
}

export interface BrowserSession {
  sessionId: string;
  runId: string;
  agentId: string;
  agentName: string;
  color: string;
  context: BrowserContext;
  page: Page;
  viewport: { width: number; height: number };
  statusText: string;
  consoleErrors: string[];
  consoleWarnings: string[];
  networkErrors: NetworkErrorRecord[];
  lastElements: InteractiveElement[];
  screencast: AdaptiveScreencast;
  mode: ScreencastMode;
  onActionEvent?: (event: CursorActionEvent) => void;
}

export interface PoolLaunchOptions {
  headless?: boolean;
  maxSessions?: number;
}

export interface CreateSessionOptions {
  runId: string;
  agentId: string;
  agentName: string;
  color?: string;
  viewport?: { width: number; height: number };
  extraHeaders?: Record<string, string>;
  enableScreencast?: boolean;
}

const MAX_BUFFER = 50;

function pushRing<T>(arr: T[], item: T, max = MAX_BUFFER): void {
  arr.push(item);
  if (arr.length > max) {
    arr.splice(0, arr.length - max);
  }
}

export class HybridBrowserPool {
  private browser: Browser | null = null;
  private sessions = new Map<string, BrowserSession>();
  private focusedSessionId: string | null = null;
  private maxSessions = 10;
  private colorCounter = 0;

  constructor(private readonly hub?: WsHub) {}

  isLaunched(): boolean {
    return Boolean(this.browser?.isConnected());
  }

  async launch(options: PoolLaunchOptions = {}): Promise<void> {
    if (this.isLaunched()) return;
    this.maxSessions = options.maxSessions ?? 10;

    const exe = resolveBrowserExecutable();
    const launchArgs = [
      "--disable-blink-features=AutomationControlled",
      "--no-sandbox",
      "--disable-dev-shm-usage",
    ];

    this.browser = await chromium.launch({
      headless: options.headless ?? true,
      executablePath:
        exe.source === "patchright-chromium" ? undefined : exe.executablePath,
      args: launchArgs,
    });
  }

  async createSession(opts: CreateSessionOptions): Promise<BrowserSession> {
    if (!this.isLaunched()) {
      await this.launch();
    }
    if (this.sessions.size >= this.maxSessions) {
      throw new Error(
        `Browser pool reached max concurrent sessions (${this.maxSessions}).`
      );
    }

    const sessionId = `bs_${randomUUID().slice(0, 8)}`;
    const color = opts.color ?? pickAgentColor(this.colorCounter++);
    const viewport = opts.viewport ?? { width: 1280, height: 800 };

    const context = await this.browser!.newContext({
      viewport,
      extraHTTPHeaders: opts.extraHeaders,
    });

    await context.addInitScript({
      content: buildCursorOverlayInitScript({
        agentName: opts.agentName,
        color,
      }),
    });

    const page = await context.newPage();

    const session: BrowserSession = {
      sessionId,
      runId: opts.runId,
      agentId: opts.agentId,
      agentName: opts.agentName,
      color,
      context,
      page,
      viewport,
      statusText: "idle",
      consoleErrors: [],
      consoleWarnings: [],
      networkErrors: [],
      lastElements: [],
      mode: "grid",
      screencast: null as unknown as AdaptiveScreencast,
    };

    const requestStartTimes = new WeakMap<object, number>();
    page.on("request", (req) => {
      requestStartTimes.set(req, Date.now());
    });

    const emitTelemetry = (latest?: {
      latestConsoleError?: string;
      latestNetworkError?: string;
    }) => {
      const timestamp = new Date().toISOString();
      this.hub?.broadcast({
        type: "browser:telemetry",
        timestamp,
        payload: {
          runId: session.runId,
          sessionId: session.sessionId,
          agentId: session.agentId,
          consoleErrorCount: session.consoleErrors.length,
          networkErrorCount: session.networkErrors.length,
          latestConsoleError: latest?.latestConsoleError,
          latestNetworkError: latest?.latestNetworkError,
          timestamp,
        },
      });
    };

    // Patchright stealth disables CDP Runtime.enable, so page.on('console') may not fire.
    // Expose a lightweight binding + init script so console.error & unhandled errors are always captured.
    await page
      .exposeFunction("__torveReportError", (kind: string, message: string) => {
        if (kind === "warning") {
          pushRing(session.consoleWarnings, message);
        } else {
          pushRing(session.consoleErrors, message);
          emitTelemetry({ latestConsoleError: message });
        }
      })
      .catch(() => {});

    await context
      .addInitScript({
        content: `(() => {
          const origError = console.error.bind(console);
          console.error = (...args) => {
            try {
              const msg = args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
              if (typeof window.__torveReportError === 'function') {
                window.__torveReportError('error', msg);
              }
            } catch {}
            return origError(...args);
          };
          const origWarn = console.warn.bind(console);
          console.warn = (...args) => {
            try {
              const msg = args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
              if (typeof window.__torveReportError === 'function') {
                window.__torveReportError('warning', msg);
              }
            } catch {}
            return origWarn(...args);
          };
          window.addEventListener('error', (e) => {
            try {
              if (typeof window.__torveReportError === 'function') {
                window.__torveReportError('error', e.message || String(e));
              }
            } catch {}
          });
          window.addEventListener('unhandledrejection', (e) => {
            try {
              if (typeof window.__torveReportError === 'function') {
                window.__torveReportError('error', String(e.reason || e));
              }
            } catch {}
          });
        })();`,
      })
      .catch(() => {});

    session.screencast = new AdaptiveScreencast(page, this.hub, {
      runId: opts.runId,
      sessionId,
      agentId: opts.agentId,
      agentName: opts.agentName,
      color,
      getStatusText: () => session.statusText,
    });

    page.on("console", (msg) => {
      const type = msg.type();
      if (type === "error") {
        const text = msg.text();
        pushRing(session.consoleErrors, text);
        emitTelemetry({ latestConsoleError: text });
      } else if (type === "warning") {
        pushRing(session.consoleWarnings, msg.text());
      }
    });

    page.on("pageerror", (err) => {
      const text = err.message || String(err);
      pushRing(session.consoleErrors, text);
      emitTelemetry({ latestConsoleError: text });
    });

    page.on("response", (res) => {
      const status = res.status();
      if (status >= 400) {
        const req = res.request();
        const started = requestStartTimes.get(req);
        const rec: NetworkErrorRecord = {
          method: req.method(),
          url: res.url(),
          status,
          durationMs: started ? Date.now() - started : undefined,
          timestamp: new Date().toISOString(),
        };
        pushRing(session.networkErrors, rec);
        emitTelemetry({
          latestNetworkError: `${rec.method} ${rec.url} -> ${rec.status}`,
        });
      }
    });

    page.on("requestfailed", (req) => {
      const started = requestStartTimes.get(req);
      const rec: NetworkErrorRecord = {
        method: req.method(),
        url: req.url(),
        errorText: req.failure()?.errorText ?? "request_failed",
        durationMs: started ? Date.now() - started : undefined,
        timestamp: new Date().toISOString(),
      };
      pushRing(session.networkErrors, rec);
      emitTelemetry({
        latestNetworkError: `${rec.method} ${rec.url} -> ${rec.errorText}`,
      });
    });

    this.sessions.set(sessionId, session);

    this.hub?.broadcast({
      type: "agent:spawned",
      timestamp: new Date().toISOString(),
      payload: {
        runId: opts.runId,
        sessionId,
        agentId: opts.agentId,
        agentName: opts.agentName,
        agentType: "browser_functional",
        color,
        url: page.url(),
      },
    });

    if (opts.enableScreencast !== false) {
      await session.screencast.start("grid").catch(() => {});
    }

    return session;
  }

  getSession(sessionId: string): BrowserSession | undefined {
    return this.sessions.get(sessionId);
  }

  listSessions(): BrowserSessionInfo[] {
    return Array.from(this.sessions.values()).map((s) => ({
      sessionId: s.sessionId,
      runId: s.runId,
      agentId: s.agentId,
      agentName: s.agentName,
      color: s.color,
      url: s.page.url(),
      statusText: s.statusText,
      viewport: s.viewport,
      mode: s.mode,
      consoleErrorCount: s.consoleErrors.length,
      networkErrorCount: s.networkErrors.length,
    }));
  }

  async setFocusSession(sessionId: string | null): Promise<void> {
    this.focusedSessionId = sessionId;
    const ops: Promise<void>[] = [];
    for (const session of this.sessions.values()) {
      const nextMode: ScreencastMode =
        sessionId && session.sessionId === sessionId ? "focus" : "grid";
      session.mode = nextMode;
      ops.push(session.screencast.setMode(nextMode).catch(() => {}));
    }
    await Promise.all(ops);
  }

  getFocusedSessionId(): string | null {
    return this.focusedSessionId;
  }

  async closeSession(sessionId: string, reason = "closed"): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    this.sessions.delete(sessionId);
    if (this.focusedSessionId === sessionId) {
      this.focusedSessionId = null;
    }
    await session.screencast.stop().catch(() => {});
    await session.context.close().catch(() => {});
    const timestamp = new Date().toISOString();
    this.hub?.broadcast({
      type: "agent:closed",
      timestamp,
      payload: {
        runId: session.runId,
        sessionId: session.sessionId,
        agentId: session.agentId,
        reason,
        timestamp,
      },
    });
  }

  async closeAll(): Promise<void> {
    const ids = Array.from(this.sessions.keys());
    await Promise.all(ids.map((id) => this.closeSession(id)));
    if (this.browser) {
      const b = this.browser;
      this.browser = null;
      await b.close().catch(() => {});
    }
  }
}
