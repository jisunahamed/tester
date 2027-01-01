import type {
  BrowserSessionInfo,
  ReleaseGate,
  RunAnalysis,
  RunControlState,
  TestCaseRecord,
  WsEvent,
} from "@torve-qa/shared";
import {
  CORE_HTTP_URL,
  CORE_WS_URL,
  fetchRunDetail,
  getRunAnalysis,
  setBrowserFocusHttp,
} from "./core";

export interface ActivityEntry {
  id: string;
  timestamp: string;
  kind: "spawn" | "close" | "action" | "error" | "status" | "testcase" | "log";
  agentId?: string;
  agentName?: string;
  color?: string;
  title: string;
  detail?: string;
}

export interface SessionErrorEntry {
  timestamp: string;
  kind: "console" | "network";
  message: string;
}

export interface FramePayload {
  dataUrl: string;
  url: string;
  statusText: string;
  mode: "grid" | "focus";
  width: number;
  height: number;
}

export interface CursorPayload {
  x: number;
  y: number;
  action: "move" | "click" | "type" | "scroll" | "idle";
  label?: string;
  color: string;
  agentName: string;
}

export interface MissionSnapshot {
  wsConnected: boolean;
  activeRunId: string | null;
  controlState: RunControlState;
  focusedSessionId: string | null;
  sessions: BrowserSessionInfo[];
  testCases: TestCaseRecord[];
  executed: number;
  total: number;
  bugs: number;
  score: number | null;
  rawScore: number | null;
  releaseGate: ReleaseGate | null;
  criticalBlockerCount: number;
  analysis: RunAnalysis | null;
  liveCostUsd: number;
  activity: ActivityEntry[];
  sessionErrors: Record<string, SessionErrorEntry[]>;
  sessionActions: Record<string, ActivityEntry[]>;
}

const MAX_ACTIVITY = 300;
const MAX_SESSION_ERRORS = 50;
const MAX_SESSION_ACTIONS = 80;

type Listener = () => void;
type FrameListener = (frame: FramePayload) => void;
type CursorListener = (cursor: CursorPayload) => void;

class MissionStore {
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private started = false;
  private seq = 0;

  private listeners = new Set<Listener>();
  private frameListeners = new Map<string, Set<FrameListener>>();
  private cursorListeners = new Map<string, Set<CursorListener>>();
  private lastFrames = new Map<string, FramePayload>();
  private lastCursors = new Map<string, CursorPayload>();

  private snapshot: MissionSnapshot = {
    wsConnected: false,
    activeRunId: null,
    controlState: "idle",
    focusedSessionId: null,
    sessions: [],
    testCases: [],
    executed: 0,
    total: 0,
    bugs: 0,
    score: null,
    rawScore: null,
    releaseGate: null,
    criticalBlockerCount: 0,
    analysis: null,
    liveCostUsd: 0,
    activity: [],
    sessionErrors: {},
    sessionActions: {},
  };

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): MissionSnapshot => {
    return this.snapshot;
  };

  subscribeFrame(sessionId: string, cb: FrameListener): () => void {
    let set = this.frameListeners.get(sessionId);
    if (!set) {
      set = new Set();
      this.frameListeners.set(sessionId, set);
    }
    set.add(cb);
    const cached = this.lastFrames.get(sessionId);
    if (cached) cb(cached);
    return () => {
      set?.delete(cb);
    };
  }

  subscribeCursor(sessionId: string, cb: CursorListener): () => void {
    let set = this.cursorListeners.get(sessionId);
    if (!set) {
      set = new Set();
      this.cursorListeners.set(sessionId, set);
    }
    set.add(cb);
    const cached = this.lastCursors.get(sessionId);
    if (cached) cb(cached);
    return () => {
      set?.delete(cb);
    };
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }

  private pushActivity(entry: Omit<ActivityEntry, "id">): void {
    const item: ActivityEntry = {
      id: `act_${++this.seq}`,
      ...entry,
    };
    const activity = [item, ...this.snapshot.activity].slice(0, MAX_ACTIVITY);
    this.snapshot = { ...this.snapshot, activity };
  }

  private upsertSessionMeta(
    sessionId: string,
    patch: Partial<BrowserSessionInfo> & { sessionId: string }
  ): boolean {
    const idx = this.snapshot.sessions.findIndex((s) => s.sessionId === sessionId);
    if (idx >= 0) {
      const prev = this.snapshot.sessions[idx];
      const next = { ...prev, ...patch };
      // Skip notify if nothing structural changed
      if (
        prev.url === next.url &&
        prev.statusText === next.statusText &&
        prev.mode === next.mode &&
        prev.consoleErrorCount === next.consoleErrorCount &&
        prev.networkErrorCount === next.networkErrorCount
      ) {
        return false;
      }
      const sessions = this.snapshot.sessions.slice();
      sessions[idx] = next;
      this.snapshot = { ...this.snapshot, sessions };
      return true;
    }
    const created: BrowserSessionInfo = {
      sessionId,
      runId: patch.runId ?? this.snapshot.activeRunId ?? "active",
      agentId: patch.agentId ?? sessionId,
      agentName: patch.agentName ?? sessionId,
      color: patch.color ?? "#38BDF8",
      url: patch.url ?? "",
      statusText: patch.statusText ?? "running",
      viewport: patch.viewport ?? { width: 1280, height: 800 },
      mode: patch.mode ?? "grid",
      consoleErrorCount: patch.consoleErrorCount ?? 0,
      networkErrorCount: patch.networkErrorCount ?? 0,
      sessionKind: patch.sessionKind ?? "browser",
    };
    this.snapshot = {
      ...this.snapshot,
      sessions: [...this.snapshot.sessions, created],
    };
    return true;
  }

  async hydrateActiveState(): Promise<void> {
    try {
      const res = await fetch(`${CORE_HTTP_URL}/api/runs/active/state`, {
        headers: { Accept: "application/json" },
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        ok: boolean;
        activeRunId: string | null;
        controlState: RunControlState;
        focusedSessionId: string | null;
        sessions: BrowserSessionInfo[];
      };
      this.snapshot = {
        ...this.snapshot,
        activeRunId: data.activeRunId,
        controlState: data.controlState ?? "idle",
        focusedSessionId: data.focusedSessionId ?? null,
        sessions: data.sessions ?? [],
      };
      this.emit();
    } catch {
      // Ignore transient offline error
    }
  }

  async hydrateRunTestCases(runId: string): Promise<void> {
    try {
      const detail = await fetchRunDetail(runId);
      this.snapshot = {
        ...this.snapshot,
        activeRunId: runId,
        testCases: detail.testCases,
      };
      this.emit();
    } catch {
      // Ignore
    }
  }

  async hydrateRunAnalysis(runId: string): Promise<void> {
    try {
      const res = await getRunAnalysis(runId);
      this.snapshot = {
        ...this.snapshot,
        activeRunId: runId,
        analysis: res.analysis,
        score: res.analysis.scoreBreakdown.finalScore,
        rawScore: res.analysis.scoreBreakdown.rawScore,
        releaseGate: res.analysis.scoreBreakdown.releaseGate,
        criticalBlockerCount: res.analysis.scoreBreakdown.criticalBlockers.length,
        testCases: res.testCases,
      };
      this.emit();
    } catch {
      // Ignore
    }
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.connect();
  }

  private connect(): void {
    try {
      const ws = new WebSocket(CORE_WS_URL);
      this.ws = ws;

      ws.onopen = () => {
        this.snapshot = { ...this.snapshot, wsConnected: true };
        this.emit();
        void this.hydrateActiveState();
      };

      ws.onmessage = (ev) => {
        try {
          const parsed = JSON.parse(String(ev.data)) as WsEvent;
          if (parsed && typeof parsed.type === "string") {
            this.handleEvent(parsed);
          }
        } catch {
          // ignore malformed frames
        }
      };

      ws.onclose = () => {
        this.snapshot = { ...this.snapshot, wsConnected: false };
        this.emit();
        this.scheduleReconnect();
      };

      ws.onerror = () => {
        ws.close();
      };
    } catch {
      this.snapshot = { ...this.snapshot, wsConnected: false };
      this.emit();
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer !== null) return;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, 2000);
  }

  private handleEvent(ev: WsEvent): void {
    // === High-Frequency Imperative Channels (NO React root re-render) ===
    if (ev.type === "browser:frame") {
      const p = ev.payload;
      const frame: FramePayload = {
        dataUrl: `data:${p.mimeType};base64,${p.dataBase64}`,
        url: p.url,
        statusText: p.statusText,
        mode: p.mode,
        width: p.width,
        height: p.height,
      };
      this.lastFrames.set(p.sessionId, frame);
      const listeners = this.frameListeners.get(p.sessionId);
      if (listeners) {
        for (const cb of listeners) cb(frame);
      }

      // Only trigger structural emit if session is new or url/status/mode changed
      const changed = this.upsertSessionMeta(p.sessionId, {
        sessionId: p.sessionId,
        runId: p.runId,
        agentId: p.agentId,
        agentName: p.agentName,
        color: p.color,
        url: p.url,
        statusText: p.statusText,
        mode: p.mode,
        sessionKind: p.sessionKind,
      });
      if (changed) this.emit();
      return;
    }

    if (ev.type === "agent:cursor") {
      const p = ev.payload;
      const cursor: CursorPayload = {
        x: p.x,
        y: p.y,
        action: p.action,
        label: p.label,
        color: p.color,
        agentName: p.agentName,
      };
      this.lastCursors.set(p.sessionId, cursor);
      const listeners = this.cursorListeners.get(p.sessionId);
      if (listeners) {
        for (const cb of listeners) cb(cursor);
      }
      return;
    }

    // === Structural / Low-Frequency Channels ===
    if (ev.type === "agent:spawned") {
      const p = ev.payload;
      if (p.sessionId) {
        this.upsertSessionMeta(p.sessionId, {
          sessionId: p.sessionId,
          runId: p.runId,
          agentId: p.agentId,
          agentName: p.agentName,
          color: p.color,
          url: p.url ?? "",
          statusText: "spawned",
          sessionKind: p.sessionKind,
        });
      }
      this.pushActivity({
        timestamp: ev.timestamp,
        kind: "spawn",
        agentId: p.agentId,
        agentName: p.agentName,
        color: p.color,
        title: `${p.agentName} spawned`,
        detail: p.url,
      });
      this.emit();
      return;
    }

    if (ev.type === "agent:closed") {
      const p = ev.payload;
      const closedSession = this.snapshot.sessions.find(
        (s) => s.sessionId === p.sessionId
      );
      this.lastFrames.delete(p.sessionId);
      this.lastCursors.delete(p.sessionId);
      this.snapshot = {
        ...this.snapshot,
        focusedSessionId:
          this.snapshot.focusedSessionId === p.sessionId
            ? null
            : this.snapshot.focusedSessionId,
        sessions: this.snapshot.sessions.filter(
          (s) => s.sessionId !== p.sessionId
        ),
      };
      this.pushActivity({
        timestamp: ev.timestamp,
        kind: "close",
        agentId: p.agentId,
        agentName: closedSession?.agentName ?? p.agentId,
        color: closedSession?.color,
        title: `${closedSession?.agentName ?? p.agentId} closed (${p.reason})`,
      });
      this.emit();
      return;
    }

    if (ev.type === "browser:telemetry") {
      const p = ev.payload;
      this.upsertSessionMeta(p.sessionId, {
        sessionId: p.sessionId,
        consoleErrorCount: p.consoleErrorCount,
        networkErrorCount: p.networkErrorCount,
      });
      const existing = this.snapshot.sessionErrors[p.sessionId] ?? [];
      const additions: SessionErrorEntry[] = [];
      if (p.latestConsoleError) {
        additions.push({
          timestamp: p.timestamp,
          kind: "console",
          message: p.latestConsoleError,
        });
      }
      if (p.latestNetworkError) {
        additions.push({
          timestamp: p.timestamp,
          kind: "network",
          message: p.latestNetworkError,
        });
      }
      if (additions.length > 0) {
        const nextErrs = [...additions, ...existing].slice(
          0,
          MAX_SESSION_ERRORS
        );
        this.snapshot = {
          ...this.snapshot,
          sessionErrors: {
            ...this.snapshot.sessionErrors,
            [p.sessionId]: nextErrs,
          },
        };
        const sess = this.snapshot.sessions.find(
          (s) => s.sessionId === p.sessionId
        );
        for (const a of additions) {
          this.pushActivity({
            timestamp: a.timestamp,
            kind: "error",
            agentId: p.agentId,
            agentName: sess?.agentName ?? p.agentId,
            color: sess?.color,
            title: `${a.kind === "console" ? "Console" : "Network"} error`,
            detail: a.message,
          });
        }
      }
      this.emit();
      return;
    }

    if (ev.type === "agent:action") {
      const p = ev.payload;
      const sess = this.snapshot.sessions.find((s) => s.agentId === p.agentId);
      const entry: ActivityEntry = {
        id: `act_${++this.seq}`,
        timestamp: ev.timestamp,
        kind: "action",
        agentId: p.agentId,
        agentName: sess?.agentName ?? p.agentId,
        color: sess?.color,
        title: `${p.action}${p.target ? ` → ${p.target}` : ""}`,
        detail: p.detail,
      };
      this.snapshot = {
        ...this.snapshot,
        activity: [entry, ...this.snapshot.activity].slice(0, MAX_ACTIVITY),
      };
      if (sess) {
        const list = this.snapshot.sessionActions[sess.sessionId] ?? [];
        this.snapshot = {
          ...this.snapshot,
          sessionActions: {
            ...this.snapshot.sessionActions,
            [sess.sessionId]: [entry, ...list].slice(0, MAX_SESSION_ACTIONS),
          },
        };
      }
      this.emit();
      return;
    }

    if (ev.type === "run:status") {
      const p = ev.payload;
      let controlState: RunControlState = this.snapshot.controlState;
      if (p.status === "running") {
        controlState = p.message?.toLowerCase().includes("paused")
          ? "paused"
          : "running";
      } else if (p.status === "aborted") {
        controlState = "aborted";
      } else if (p.status === "completed" || p.status === "failed" || p.status === "idle") {
        controlState = "idle";
      }
      this.snapshot = {
        ...this.snapshot,
        activeRunId: p.runId,
        controlState,
      };
      this.pushActivity({
        timestamp: ev.timestamp,
        kind: "status",
        title: `Run ${p.runId}: ${p.status}`,
        detail: p.message,
      });
      this.emit();
      if (p.status === "completed") {
        void this.hydrateRunAnalysis(p.runId);
      }
      return;
    }

    if (ev.type === "score:updated") {
      const p = ev.payload;
      this.snapshot = {
        ...this.snapshot,
        executed: p.executed,
        total: p.total,
        bugs: p.failed,
        score: p.score,
        rawScore: p.rawScore ?? p.score,
        releaseGate: p.releaseGate,
        criticalBlockerCount: p.criticalBlockerCount,
      };
      this.emit();
      return;
    }

    if (ev.type === "testcase:updated") {
      const p = ev.payload;
      const list = this.snapshot.testCases.slice();
      const idx = list.findIndex((t) => t.id === p.testCaseId || t.code === p.code);
      if (idx >= 0) {
        list[idx] = {
          ...list[idx],
          status: p.status,
          severity: p.severity ?? list[idx].severity,
          actual: p.actual !== undefined ? p.actual : list[idx].actual,
          duration_ms: p.durationMs ?? list[idx].duration_ms,
        };
        this.snapshot = { ...this.snapshot, testCases: list };
      }
      this.pushActivity({
        timestamp: ev.timestamp,
        kind: "testcase",
        title: `${p.code} → ${p.status.toUpperCase()}`,
        detail: p.actual ?? undefined,
      });
      this.emit();
      return;
    }

    if (ev.type === "cost:updated") {
      this.snapshot = {
        ...this.snapshot,
        liveCostUsd: ev.payload.totalCostUsd,
      };
      this.emit();
      return;
    }
  }

  sendFocus(sessionId: string | null): void {
    this.snapshot = { ...this.snapshot, focusedSessionId: sessionId };
    this.emit();
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "browser:focus", sessionId }));
    } else {
      void setBrowserFocusHttp(sessionId);
    }
  }

  clearActivity(): void {
    this.snapshot = { ...this.snapshot, activity: [] };
    this.emit();
  }
}

export const missionStore = new MissionStore();
