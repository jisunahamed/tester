import type {
  ModelRole,
  ReleaseGate,
  RunStatus,
  Severity,
  TestCaseStatus,
} from "./schemas";

export interface CoreReadyEvent {
  type: "core:ready";
  timestamp: string;
  payload: {
    version: string;
    sqlite: "connected" | "disconnected";
    activeRunId: string | null;
    connectedClients: number;
  };
}

export interface RunStatusEvent {
  type: "run:status";
  timestamp: string;
  payload: {
    runId: string;
    status: RunStatus;
    message?: string;
  };
}

export interface AgentSpawnedEvent {
  type: "agent:spawned";
  timestamp: string;
  payload: {
    runId: string;
    sessionId?: string;
    agentId: string;
    agentName: string;
    agentType: string;
    color: string;
    url?: string;
    sessionKind?: "browser" | "extension" | "os_desktop";
  };
}

export interface AgentClosedEvent {
  type: "agent:closed";
  timestamp: string;
  payload: {
    runId: string;
    sessionId: string;
    agentId: string;
    reason: string;
    timestamp: string;
  };
}

export interface BrowserTelemetryEvent {
  type: "browser:telemetry";
  timestamp: string;
  payload: {
    runId: string;
    sessionId: string;
    agentId: string;
    consoleErrorCount: number;
    networkErrorCount: number;
    latestConsoleError?: string;
    latestNetworkError?: string;
    timestamp: string;
  };
}

export interface AgentActionEvent {
  type: "agent:action";
  timestamp: string;
  payload: {
    runId: string;
    agentId: string;
    action: string;
    target?: string;
    detail?: string;
  };
}

export interface AgentCursorEvent {
  type: "agent:cursor";
  timestamp: string;
  payload: {
    runId: string;
    sessionId: string;
    agentId: string;
    agentName: string;
    color: string;
    x: number;
    y: number;
    action: "move" | "click" | "type" | "scroll" | "idle";
    label?: string;
    targetRect?: {
      x: number;
      y: number;
      width: number;
      height: number;
    };
    timestamp: string;
  };
}

export interface BrowserFrameEvent {
  type: "browser:frame";
  timestamp: string;
  payload: {
    runId: string;
    sessionId: string;
    agentId: string;
    agentName: string;
    color: string;
    mode: "grid" | "focus";
    width: number;
    height: number;
    url: string;
    statusText: string;
    mimeType: "image/jpeg";
    dataBase64: string;
    timestamp: string;
    sessionKind?: "browser" | "extension" | "os_desktop";
  };
}

export interface TestCaseUpdatedEvent {
  type: "testcase:updated";
  timestamp: string;
  payload: {
    runId: string;
    testCaseId: string;
    code: string;
    status: TestCaseStatus;
    severity?: Severity | null;
    actual?: string | null;
    durationMs?: number | null;
  };
}

export interface ScoreUpdatedEvent {
  type: "score:updated";
  timestamp: string;
  payload: {
    runId: string;
    score: number;
    rawScore?: number;
    releaseGate: ReleaseGate;
    executed: number;
    total: number;
    passed: number;
    failed: number;
    blocked: number;
    criticalBlockerCount: number;
  };
}

export interface CostUpdatedEvent {
  type: "cost:updated";
  timestamp: string;
  payload: {
    runId: string;
    totalCostUsd: number;
    deltaCostUsd: number;
    totalTokens: number;
    byRole: Partial<Record<ModelRole, number>>;
  };
}

export interface LogEntryEvent {
  type: "log:entry";
  timestamp: string;
  payload: {
    level: "debug" | "info" | "warn" | "error";
    source: string;
    message: string;
    runId?: string | null;
  };
}

export type WsEvent =
  | CoreReadyEvent
  | RunStatusEvent
  | AgentSpawnedEvent
  | AgentClosedEvent
  | AgentActionEvent
  | AgentCursorEvent
  | BrowserFrameEvent
  | BrowserTelemetryEvent
  | TestCaseUpdatedEvent
  | ScoreUpdatedEvent
  | CostUpdatedEvent
  | LogEntryEvent;

export type WsEventType = WsEvent["type"];

export interface WsClientMessage {
  type: "ping" | "subscribe" | "browser:focus";
  runId?: string;
  sessionId?: string | null;
}

export interface WsPongMessage {
  type: "pong";
  timestamp: string;
}
