import type { OsUiElement } from "@torve-qa/shared";
import { z } from "zod";
import type { DbContext } from "../db/client";
import type { EvidenceStore } from "../evidence/store";
import type { AgentTool } from "../llm/agent-loop";
import type { WsHub } from "../ws/hub";
import type { DesktopStreamer } from "./desktop-streamer";
import type { OsDesktopDriver } from "./types";

export interface OsToolsContext {
  driver: OsDesktopDriver;
  streamer?: DesktopStreamer;
  runId: string;
  testCaseId: string;
  agentId: string;
  agentName: string;
  color: string;
  hub?: WsHub;
  db?: DbContext;
  evidenceStore: EvidenceStore;
  windowTitle?: string;
}

export function createOsDesktopTools(ctx: OsToolsContext): AgentTool<any>[] {
  let latestElements: OsUiElement[] = [];
  const sessionId = ctx.agentId;

  const emitCursorAndPersist = (data: {
    x: number;
    y: number;
    action: "move" | "click" | "type" | "scroll" | "idle";
    label?: string;
    targetRect?: { x: number; y: number; width: number; height: number };
  }) => {
    const timestamp = new Date().toISOString();
    ctx.hub?.broadcast({
      type: "agent:cursor",
      timestamp,
      payload: {
        runId: ctx.runId,
        sessionId,
        agentId: ctx.agentId,
        agentName: ctx.agentName,
        color: ctx.color,
        x: Math.round(data.x),
        y: Math.round(data.y),
        action: data.action,
        label: data.label,
        targetRect: data.targetRect,
        timestamp,
      },
    });
    if (ctx.db) {
      try {
        ctx.db.db
          .prepare(
            `INSERT INTO agent_events (run_id, agent_id, agent_name, color, event_type, payload_json, timestamp)
             VALUES (?, ?, ?, ?, 'agent:cursor', ?, ?)`
          )
          .run(
            ctx.runId,
            ctx.agentId,
            ctx.agentName,
            ctx.color,
            JSON.stringify({
              testCaseId: ctx.testCaseId,
              action: data.action,
              detail: data.label,
              cursor: {
                x: Math.round(data.x),
                y: Math.round(data.y),
                action: data.action,
                label: data.label,
                targetRect: data.targetRect,
              },
            }),
            timestamp
          );
      } catch {
        // ignore non-fatal DB logging errors
      }
    }
  };

  return [
    {
      name: "os_snapshot",
      description: "Read the Windows UI Automation Accessibility Tree of the active/target window.",
      parameters: z.object({}),
      execute: async () => {
        const snap = await ctx.driver.getUiTree({
          windowTitle: ctx.windowTitle,
        });
        latestElements = snap.elements;
        ctx.streamer?.setStatus(`UIA: ${snap.elements.length} controls`);
        return snap;
      },
    },
    {
      name: "os_click_element",
      description: "Fast path: click a UI Automation element by its 1-based index.",
      parameters: z.object({
        index: z.number().int().positive(),
        doubleClick: z.boolean().optional(),
      }),
      execute: async (args: { index: number; doubleClick?: boolean }) => {
        if (latestElements.length === 0) {
          const snap = await ctx.driver.getUiTree({
            windowTitle: ctx.windowTitle,
          });
          latestElements = snap.elements;
        }
        const el = latestElements.find((e) => e.index === args.index);
        if (!el) {
          return { ok: false, error: `OS element [${args.index}] not found.` };
        }
        emitCursorAndPersist({
          x: el.cx,
          y: el.cy,
          action: "click",
          label: el.name || el.controlType,
          targetRect: el.bounds,
        });
        ctx.streamer?.setStatus(`click ${el.name || el.controlType}`);
        return ctx.driver.clickAt(el.cx, el.cy, {
          doubleClick: args.doubleClick,
        });
      },
    },
    {
      name: "os_click_coords",
      description: "Vision fallback: click raw screen coordinates (x, y).",
      parameters: z.object({
        x: z.number(),
        y: z.number(),
        label: z.string().optional(),
      }),
      execute: async (args: { x: number; y: number; label?: string }) => {
        emitCursorAndPersist({
          x: args.x,
          y: args.y,
          action: "click",
          label: args.label ?? `click (${args.x}, ${args.y})`,
        });
        return ctx.driver.clickAt(args.x, args.y);
      },
    },
    {
      name: "os_type_text",
      description: "Type text into the currently focused desktop control.",
      parameters: z.object({ text: z.string() }),
      execute: async (args: { text: string }) => ctx.driver.typeText(args.text),
    },
    {
      name: "os_press_key",
      description: "Press a keyboard key (Enter, Tab, Escape, etc.).",
      parameters: z.object({ key: z.string() }),
      execute: async (args: { key: string }) => ctx.driver.pressKey(args.key),
    },
    {
      name: "os_scroll",
      description: "Scroll vertically at coordinates (x, y).",
      parameters: z.object({
        x: z.number(),
        y: z.number(),
        deltaY: z.number(),
      }),
      execute: async (args: { x: number; y: number; deltaY: number }) =>
        ctx.driver.scroll(args.x, args.y, args.deltaY),
    },
    {
      name: "os_list_windows",
      description: "List visible top-level OS windows.",
      parameters: z.object({}),
      execute: async () => ctx.driver.listWindows(),
    },
    {
      name: "os_screenshot",
      description: "Capture a JPEG screenshot of the desktop or target window and save to EvidenceStore.",
      parameters: z.object({ label: z.string().optional() }),
      execute: async (args: { label?: string }) => {
        const cap = await ctx.driver.captureScreen({
          windowTitle: ctx.windowTitle,
          maxWidth: 1280,
          quality: 75,
        });
        const ev = ctx.evidenceStore.saveScreenshot({
          runId: ctx.runId,
          testCaseId: ctx.testCaseId,
          bufferOrBase64: cap.dataBase64,
          label: args.label ?? "os_capture",
          metadata: { width: cap.width, height: cap.height },
        });
        return {
          ok: true,
          evidenceId: ev.id,
          width: cap.width,
          height: cap.height,
          mimeType: cap.mimeType,
          dataBase64: cap.dataBase64,
        };
      },
    },
  ];
}
