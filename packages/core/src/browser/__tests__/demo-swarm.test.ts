import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WsEvent } from "@torve-qa/shared";
import { getDb } from "../../db/client";
import { createCoreServer } from "../../server";

describe("DemoSwarmRunner & Mission Control Telemetry", () => {
  test("launches 4 real Patchright sessions, streams frames & cursors over WS, pauses/resumes, switches focus, and aborts cleanly", async () => {
    const dir = mkdtempSync(join(tmpdir(), "torve-qa-demo-"));
    const db = getDb(join(dir, "demo.sqlite"));
    const srv = createCoreServer({ host: "127.0.0.1", port: 0, db });

    const spawned: string[] = [];
    const closed: string[] = [];
    const frames: Array<{ sessionId: string; mode: string }> = [];
    const cursors: string[] = [];

    const ws = new WebSocket(`ws://${srv.host}:${srv.port}/ws`);
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("WS open timeout")), 4000);
      ws.onopen = () => {
        clearTimeout(t);
        resolve();
      };
      ws.onerror = (e) => {
        clearTimeout(t);
        reject(e);
      };
    });

    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data)) as WsEvent;
      if (msg.type === "agent:spawned") {
        spawned.push(msg.payload.agentId);
      } else if (msg.type === "agent:closed") {
        closed.push(msg.payload.sessionId);
      } else if (msg.type === "browser:frame") {
        frames.push({ sessionId: msg.payload.sessionId, mode: msg.payload.mode });
      } else if (msg.type === "agent:cursor") {
        cursors.push(msg.payload.sessionId);
      }
    };

    try {
      const startRes = (await (
        await fetch(`http://${srv.host}:${srv.port}/api/browser/demo/start`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ count: 4 }),
        })
      ).json()) as { ok: boolean; runId: string; sessionCount: number };

      expect(startRes.ok).toBe(true);
      expect(startRes.sessionCount).toBe(4);

      // Let swarm execute briefly and emit frames + cursor events
      await new Promise((r) => setTimeout(r, 2500));

      expect(new Set(spawned).size).toBe(4);
      const activeSessions = srv.browserPool.listSessions();
      expect(activeSessions.length).toBe(4);

      // Pause & resume via RunController
      expect(srv.runController.pause(startRes.runId)).toBe(true);
      expect(srv.runController.getState().controlState).toBe("paused");
      expect(srv.runController.resume(startRes.runId)).toBe(true);
      expect(srv.runController.getState().controlState).toBe("running");

      // Switch focus via WebSocket message
      const firstId = activeSessions[0].sessionId;
      ws.send(JSON.stringify({ type: "browser:focus", sessionId: firstId }));
      await new Promise((r) => setTimeout(r, 600));
      expect(srv.browserPool.getFocusedSessionId()).toBe(firstId);

      // Stop / abort cleanly
      const stopRes = (await (
        await fetch(`http://${srv.host}:${srv.port}/api/browser/demo/stop`, {
          method: "POST",
        })
      ).json()) as { ok: boolean };
      expect(stopRes.ok).toBe(true);

      await new Promise((r) => setTimeout(r, 400));

      expect(srv.browserPool.listSessions().length).toBe(0);
      expect(closed.length).toBe(4);
      expect(frames.length).toBeGreaterThan(0);
      expect(cursors.length).toBeGreaterThan(0);

      console.log(
        `[DemoSwarm E2E] spawned=${new Set(spawned).size}, closed=${closed.length}, frames=${frames.length}, cursors=${cursors.length}`
      );
    } finally {
      ws.close();
      await srv.demoSwarm.stop().catch(() => {});
      await srv.browserPool.closeAll().catch(() => {});
      srv.stop();
      db.close();
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore Windows temp WAL handle
      }
    }
  }, 45_000);
});
