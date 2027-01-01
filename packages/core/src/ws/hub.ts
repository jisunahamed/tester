import type { ServerWebSocket } from "bun";
import type {
  WsClientMessage,
  WsEvent,
  WsPongMessage,
} from "@torve-qa/shared";

export interface WsSocketData {
  id: string;
  connectedAt: string;
  subscribedRunId?: string;
}

export class WsHub {
  private readonly clients = new Set<ServerWebSocket<WsSocketData>>();
  private onFocusHandler?: (sessionId: string | null) => void | Promise<void>;

  setFocusHandler(
    handler: (sessionId: string | null) => void | Promise<void>
  ): void {
    this.onFocusHandler = handler;
  }

  add(ws: ServerWebSocket<WsSocketData>): void {
    this.clients.add(ws);
  }

  remove(ws: ServerWebSocket<WsSocketData>): void {
    this.clients.delete(ws);
  }

  get size(): number {
    return this.clients.size;
  }

  send(ws: ServerWebSocket<WsSocketData>, payload: WsEvent | WsPongMessage): void {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      this.clients.delete(ws);
    }
  }

  broadcast(event: WsEvent): void {
    const serialized = JSON.stringify(event);
    for (const client of this.clients) {
      try {
        client.send(serialized);
      } catch {
        this.clients.delete(client);
      }
    }
  }

  handleMessage(ws: ServerWebSocket<WsSocketData>, raw: string | Buffer): void {
    const text = typeof raw === "string" ? raw : raw.toString("utf8");
    if (text === "ping") {
      this.send(ws, { type: "pong", timestamp: new Date().toISOString() });
      return;
    }

    try {
      const parsed = JSON.parse(text) as Partial<WsClientMessage>;
      if (parsed.type === "ping") {
        this.send(ws, { type: "pong", timestamp: new Date().toISOString() });
      } else if (parsed.type === "subscribe") {
        ws.data.subscribedRunId = parsed.runId;
      } else if (parsed.type === "browser:focus") {
        const target =
          typeof parsed.sessionId === "string" || parsed.sessionId === null
            ? parsed.sessionId
            : null;
        void this.onFocusHandler?.(target);
      }
    } catch {
      // Ignore malformed client frames in Step 1
    }
  }

  closeAll(): void {
    for (const client of this.clients) {
      try {
        client.close(1001, "Server shutting down");
      } catch {
        // Ignore
      }
    }
    this.clients.clear();
  }
}
