import { z } from "zod";
import type { AgentTool } from "../llm/agent-loop";
import type { WsHub } from "../ws/hub";
import { buildCursorOverlayInitScript } from "./cursor-overlay";
import { extractDomTree, extractPageSnapshot } from "./dom-tree";
import type { BrowserSession } from "./pool";

export interface BrowserActionResult {
  ok: boolean;
  url: string;
  title: string;
  newConsoleErrors: string[];
  newNetworkErrors: string[];
  error?: string;
}

function emitCursor(
  hub: WsHub | undefined,
  session: BrowserSession,
  data: {
    x: number;
    y: number;
    action: "move" | "click" | "type" | "scroll" | "idle";
    label?: string;
    targetRect?: { x: number; y: number; width: number; height: number };
  }
): void {
  const timestamp = new Date().toISOString();
  const rx = Math.round(data.x);
  const ry = Math.round(data.y);
  hub?.broadcast({
    type: "agent:cursor",
    timestamp,
    payload: {
      runId: session.runId,
      sessionId: session.sessionId,
      agentId: session.agentId,
      agentName: session.agentName,
      color: session.color,
      x: rx,
      y: ry,
      action: data.action,
      label: data.label,
      targetRect: data.targetRect,
      timestamp,
    },
  });
  session.onActionEvent?.({
    action: data.action,
    x: rx,
    y: ry,
    label: data.label,
    targetRect: data.targetRect,
    url: session.page.url(),
  });
}

async function runWithErrorDelta(
  session: BrowserSession,
  fn: () => Promise<void>
): Promise<BrowserActionResult> {
  const consoleStart = session.consoleErrors.length;
  const networkStart = session.networkErrors.length;
  try {
    await fn();
    return {
      ok: true,
      url: session.page.url(),
      title: await session.page.title().catch(() => ""),
      newConsoleErrors: session.consoleErrors.slice(consoleStart),
      newNetworkErrors: session.networkErrors
        .slice(networkStart)
        .map((n) => `${n.method} ${n.url} -> ${n.status ?? n.errorText}`),
    };
  } catch (err) {
    return {
      ok: false,
      url: session.page.url(),
      title: await session.page.title().catch(() => ""),
      newConsoleErrors: session.consoleErrors.slice(consoleStart),
      newNetworkErrors: session.networkErrors
        .slice(networkStart)
        .map((n) => `${n.method} ${n.url} -> ${n.status ?? n.errorText}`),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function waitForSettled(
  session: BrowserSession,
  timeoutMs = 3000
): Promise<void> {
  await session.page
    .waitForLoadState("networkidle", { timeout: Math.min(timeoutMs, 2500) })
    .catch(() => {});
  await session.page.waitForTimeout(150).catch(() => {});
}

async function ensureCursorInjected(session: BrowserSession): Promise<void> {
  const hasApi = await session.page
    .evaluate(() =>
      Boolean((window as unknown as { __torveCursor?: unknown }).__torveCursor)
    )
    .catch(() => false);
  if (!hasApi) {
    const script = buildCursorOverlayInitScript({
      agentName: session.agentName,
      color: session.color,
    });
    await session.page.evaluate(script).catch(() => {});
  }
}

async function resolveElement(session: BrowserSession, index: number) {
  let el = session.lastElements.find((e) => e.index === index);
  if (!el) {
    session.lastElements = await extractDomTree(session.page);
    el = session.lastElements.find((e) => e.index === index);
  }
  if (!el) {
    throw new Error(`Element index [${index}] not found in DOM tree.`);
  }
  return el;
}

export async function navigate(
  session: BrowserSession,
  url: string,
  hub?: WsHub
): Promise<BrowserActionResult> {
  session.statusText = `Navigating to ${url}`;
  emitCursor(hub, session, { x: 24, y: 24, action: "idle", label: `nav ${url}` });
  const res = await runWithErrorDelta(session, async () => {
    await session.page.goto(url, { waitUntil: "domcontentloaded", timeout: 25_000 });
    await waitForSettled(session, 2000);
    session.lastElements = await extractDomTree(session.page).catch(() => []);
  });
  session.statusText = res.ok ? `Loaded ${res.url}` : `Error: ${res.error}`;
  return res;
}

export async function clickElement(
  session: BrowserSession,
  index: number,
  hub?: WsHub
): Promise<BrowserActionResult> {
  return runWithErrorDelta(session, async () => {
    const el = await resolveElement(session, index);
    const label = el.text ? `click ${el.text.slice(0, 24)}` : `click [${index}]`;
    session.statusText = label;
    emitCursor(hub, session, {
      x: el.rect.cx,
      y: el.rect.cy,
      action: "click",
      label,
      targetRect: el.rect,
    });
    await ensureCursorInjected(session);
    await session.page
      .evaluate(
        ([x, y, rect, lbl]) => {
          const cur = (window as unknown as { __torveCursor?: any }).__torveCursor;
          if (cur) return cur.clickAt(x, y, rect, lbl);
        },
        [el.rect.cx, el.rect.cy, el.rect, label] as const
      )
      .catch(() => {});
    await session.page.mouse.click(el.rect.cx, el.rect.cy);
    await waitForSettled(session, 1500);
    session.lastElements = await extractDomTree(session.page).catch(() => []);
  });
}

export async function typeElement(
  session: BrowserSession,
  index: number,
  text: string,
  options: { clear?: boolean; pressEnter?: boolean } = {},
  hub?: WsHub
): Promise<BrowserActionResult> {
  return runWithErrorDelta(session, async () => {
    const el = await resolveElement(session, index);
    const label = `type [${index}]`;
    session.statusText = label;
    emitCursor(hub, session, {
      x: el.rect.cx,
      y: el.rect.cy,
      action: "type",
      label,
      targetRect: el.rect,
    });
    await ensureCursorInjected(session);
    await session.page
      .evaluate(
        ([x, y, rect, lbl]) => {
          const cur = (window as unknown as { __torveCursor?: any }).__torveCursor;
          if (cur) {
            cur.moveTo(x, y, { durationMs: 120, label: lbl });
            cur.highlightRect(rect, lbl, 600);
          }
        },
        [el.rect.cx, el.rect.cy, el.rect, label] as const
      )
      .catch(() => {});
    await session.page.mouse.click(el.rect.cx, el.rect.cy);
    if (options.clear !== false) {
      await session.page.keyboard.press("Control+A");
      await session.page.keyboard.press("Backspace");
    }
    await session.page.keyboard.type(text, { delay: 12 });
    if (options.pressEnter) {
      await session.page.keyboard.press("Enter");
      await waitForSettled(session, 1500);
    }
    session.lastElements = await extractDomTree(session.page).catch(() => []);
  });
}

export async function selectOption(
  session: BrowserSession,
  index: number,
  value: string,
  hub?: WsHub
): Promise<BrowserActionResult> {
  return runWithErrorDelta(session, async () => {
    const el = await resolveElement(session, index);
    session.statusText = `select ${value}`;
    emitCursor(hub, session, {
      x: el.rect.cx,
      y: el.rect.cy,
      action: "click",
      label: `select ${value}`,
      targetRect: el.rect,
    });
    await session.page.locator(el.selectorHint).first().selectOption(value);
    session.lastElements = await extractDomTree(session.page).catch(() => []);
  });
}

export async function pressKey(
  session: BrowserSession,
  key: string,
  hub?: WsHub
): Promise<BrowserActionResult> {
  return runWithErrorDelta(session, async () => {
    session.statusText = `press ${key}`;
    emitCursor(hub, session, { x: 24, y: 24, action: "type", label: `key ${key}` });
    await session.page.keyboard.press(key);
    await waitForSettled(session, 800);
  });
}

export async function scrollPage(
  session: BrowserSession,
  direction: "up" | "down" | "left" | "right",
  amount = 450,
  hub?: WsHub
): Promise<BrowserActionResult> {
  return runWithErrorDelta(session, async () => {
    const dx = direction === "right" ? amount : direction === "left" ? -amount : 0;
    const dy = direction === "down" ? amount : direction === "up" ? -amount : 0;
    session.statusText = `scroll ${direction}`;
    emitCursor(hub, session, {
      x: Math.round(session.viewport.width / 2),
      y: Math.round(session.viewport.height / 2),
      action: "scroll",
      label: `scroll ${direction}`,
    });
    await session.page.mouse.wheel(dx, dy);
    await session.page.waitForTimeout(200);
    session.lastElements = await extractDomTree(session.page).catch(() => []);
  });
}

// === Vision / Coordinate Fallback ===

export async function clickCoords(
  session: BrowserSession,
  x: number,
  y: number,
  label?: string,
  hub?: WsHub
): Promise<BrowserActionResult> {
  return runWithErrorDelta(session, async () => {
    session.statusText = label ?? `click (${x}, ${y})`;
    emitCursor(hub, session, {
      x,
      y,
      action: "click",
      label: session.statusText,
    });
    await ensureCursorInjected(session);
    await session.page
      .evaluate(
        ([px, py, lbl]) => {
          const cur = (window as unknown as { __torveCursor?: any }).__torveCursor;
          if (cur) return cur.clickAt(px, py, null, lbl);
        },
        [x, y, session.statusText] as const
      )
      .catch(() => {});
    await session.page.mouse.click(x, y);
    await waitForSettled(session, 800);
  });
}

export async function typeRawText(
  session: BrowserSession,
  text: string
): Promise<BrowserActionResult> {
  return runWithErrorDelta(session, async () => {
    await session.page.keyboard.type(text, { delay: 10 });
  });
}

export async function dragCoords(
  session: BrowserSession,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): Promise<BrowserActionResult> {
  return runWithErrorDelta(session, async () => {
    await session.page.mouse.move(x1, y1);
    await session.page.mouse.down();
    await session.page.mouse.move(x2, y2, { steps: 10 });
    await session.page.mouse.up();
  });
}

export async function captureScreenshot(
  session: BrowserSession,
  options: { fullPage?: boolean; quality?: number; savePath?: string } = {}
): Promise<{ mimeType: "image/jpeg"; dataBase64: string; path?: string }> {
  const buf = await session.page.screenshot({
    type: "jpeg",
    quality: options.quality ?? 75,
    fullPage: options.fullPage ?? false,
    path: options.savePath,
  });
  return {
    mimeType: "image/jpeg",
    dataBase64: buf.toString("base64"),
    path: options.savePath,
  };
}

export function createBrowserTools(
  session: BrowserSession,
  _runId: string,
  hub?: WsHub
): AgentTool<any>[] {
  return [
    {
      name: "browser_navigate",
      description: "Navigate the browser tab to a URL.",
      parameters: z.object({ url: z.string() }),
      execute: async (args: { url: string }) => navigate(session, args.url, hub),
    },
    {
      name: "browser_snapshot",
      description: "Extract compact interactive DOM tree, aria snapshot, and recent errors.",
      parameters: z.object({}),
      execute: async () => {
        const snap = await extractPageSnapshot(
          session.page,
          session.consoleErrors,
          session.networkErrors.map(
            (n) => `${n.method} ${n.url} -> ${n.status ?? n.errorText}`
          )
        );
        session.lastElements = snap.interactiveElements;
        return snap;
      },
    },
    {
      name: "browser_click",
      description: "Click an interactive element by its 1-based DOM index.",
      parameters: z.object({ index: z.number().int().positive() }),
      execute: async (args: { index: number }) =>
        clickElement(session, args.index, hub),
    },
    {
      name: "browser_type",
      description: "Type text into an interactive input element by index.",
      parameters: z.object({
        index: z.number().int().positive(),
        text: z.string(),
        clear: z.boolean().optional(),
        pressEnter: z.boolean().optional(),
      }),
      execute: async (args: {
        index: number;
        text: string;
        clear?: boolean;
        pressEnter?: boolean;
      }) =>
        typeElement(
          session,
          args.index,
          args.text,
          { clear: args.clear, pressEnter: args.pressEnter },
          hub
        ),
    },
    {
      name: "browser_select",
      description: "Select an option value on a <select> element by index.",
      parameters: z.object({
        index: z.number().int().positive(),
        value: z.string(),
      }),
      execute: async (args: { index: number; value: string }) =>
        selectOption(session, args.index, args.value, hub),
    },
    {
      name: "browser_press_key",
      description: "Press a keyboard key (e.g., Enter, Escape, Tab).",
      parameters: z.object({ key: z.string() }),
      execute: async (args: { key: string }) => pressKey(session, args.key, hub),
    },
    {
      name: "browser_scroll",
      description: "Scroll the viewport in a direction.",
      parameters: z.object({
        direction: z.enum(["up", "down", "left", "right"]),
        amount: z.number().int().positive().optional(),
      }),
      execute: async (args: {
        direction: "up" | "down" | "left" | "right";
        amount?: number;
      }) => scrollPage(session, args.direction, args.amount, hub),
    },
    {
      name: "browser_click_coords",
      description: "Vision fallback: click raw viewport coordinates (x, y).",
      parameters: z.object({
        x: z.number(),
        y: z.number(),
        label: z.string().optional(),
      }),
      execute: async (args: { x: number; y: number; label?: string }) =>
        clickCoords(session, args.x, args.y, args.label, hub),
    },
    {
      name: "browser_screenshot",
      description: "Capture a JPEG screenshot of the current viewport.",
      parameters: z.object({
        fullPage: z.boolean().optional(),
        quality: z.number().int().min(20).max(95).optional(),
      }),
      execute: async (args: { fullPage?: boolean; quality?: number }) =>
        captureScreenshot(session, args),
    },
  ];
}
