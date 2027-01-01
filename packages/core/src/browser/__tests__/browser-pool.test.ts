import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { WsEvent } from "@torve-qa/shared";
import { WsHub } from "../../ws/hub";
import {
  clickCoords,
  clickElement,
  extractPageSnapshot,
  HybridBrowserPool,
  navigate,
  typeElement,
} from "../index";

function createFixtureServer() {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const url = new URL(req.url);

      if (url.pathname === "/api/login" && req.method === "POST") {
        return req.json().then((body: any) => {
          if (body.email === "alice@test.com" && body.password === "secret123") {
            return new Response(JSON.stringify({ ok: true, user: "alice" }), {
              status: 200,
              headers: {
                "Content-Type": "application/json",
                "Set-Cookie": "torve_session=alice_tok; Path=/; HttpOnly",
              },
            });
          }
          return new Response(
            JSON.stringify({ ok: false, error: "Invalid email or password" }),
            {
              status: 401,
              headers: { "Content-Type": "application/json" },
            }
          );
        });
      }

      if (url.pathname === "/api/boom") {
        return new Response(JSON.stringify({ error: "Simulated 500" }), {
          status: 500,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (url.pathname === "/dashboard") {
        const cookie = req.headers.get("cookie") ?? "";
        if (!cookie.includes("torve_session=alice_tok")) {
          return new Response(null, {
            status: 302,
            headers: { Location: "/login" },
          });
        }
        return new Response(
          `<!doctype html>
          <html><head><title>Dashboard</title></head>
          <body style="font-family: sans-serif; padding: 20px;">
            <h1 id="welcome">Welcome Alice</h1>
            <button id="boom-btn" onclick="console.error('Boom JS error'); fetch('/api/boom');">Trigger Error</button>
            <div style="margin-top: 20px;">
              <canvas id="target-canvas" width="240" height="100" style="border: 1px solid #333; cursor: pointer;"></canvas>
              <div id="canvas-status">not-clicked</div>
            </div>
            <script>
              const c = document.getElementById('target-canvas');
              const ctx = c.getContext('2d');
              ctx.fillStyle = '#0ea5e9';
              ctx.fillRect(0, 0, 240, 100);
              c.addEventListener('click', () => {
                document.getElementById('canvas-status').textContent = 'canvas-clicked';
              });
            </script>
          </body></html>`,
          { headers: { "Content-Type": "text/html" } }
        );
      }

      if (url.pathname === "/login" || url.pathname === "/") {
        return new Response(
          `<!doctype html>
          <html><head><title>Login</title></head>
          <body style="font-family: sans-serif; padding: 24px;">
            <h1>Fixture Login</h1>
            <form id="login-form">
              <div><input type="email" name="email" placeholder="Email" /></div>
              <div style="margin-top: 8px;"><input type="password" name="password" placeholder="Password" /></div>
              <div style="margin-top: 12px;"><button type="submit">Sign in</button></div>
              <div id="err" style="color: red; margin-top: 8px;"></div>
            </form>
            <script>
              document.getElementById('login-form').addEventListener('submit', async (e) => {
                e.preventDefault();
                const email = document.querySelector('input[name="email"]').value;
                const password = document.querySelector('input[name="password"]').value;
                const res = await fetch('/api/login', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ email, password })
                });
                if (res.ok) {
                  location.href = '/dashboard';
                } else {
                  const data = await res.json();
                  document.getElementById('err').textContent = data.error;
                }
              });
            </script>
          </body></html>`,
          { headers: { "Content-Type": "text/html" } }
        );
      }

      return new Response("Not found", { status: 404 });
    },
  });
}

describe("HybridBrowserPool E2E (Patchright)", () => {
  let fixture: ReturnType<typeof createFixtureServer>;
  let baseUrl = "";
  let pool: HybridBrowserPool;
  let hub: WsHub;
  const receivedFrames: Array<{
    sessionId: string;
    mode: string;
    mimeType: string;
    dataLen: number;
  }> = [];
  const receivedCursors: Array<{ sessionId: string; action: string }> = [];

  beforeAll(async () => {
    fixture = createFixtureServer();
    baseUrl = `http://127.0.0.1:${fixture.port}`;

    hub = new WsHub();
    // Attach a mock WebSocket client so AdaptiveScreencast sees hub.size > 0
    const mockClient = {
      send(raw: string) {
        try {
          const ev = JSON.parse(raw) as WsEvent;
          if (ev.type === "browser:frame") {
            receivedFrames.push({
              sessionId: ev.payload.sessionId,
              mode: ev.payload.mode,
              mimeType: ev.payload.mimeType,
              dataLen: ev.payload.dataBase64.length,
            });
          } else if (ev.type === "agent:cursor") {
            receivedCursors.push({
              sessionId: ev.payload.sessionId,
              action: ev.payload.action,
            });
          }
        } catch {
          // ignore
        }
      },
      close() {},
    } as any;
    hub.add(mockClient);

    pool = new HybridBrowserPool(hub);
    await pool.launch({ headless: true, maxSessions: 6 });
  }, 30_000);

  afterAll(async () => {
    await pool.closeAll();
    fixture.stop(true);
  });

  test("runs 4 parallel isolated contexts, DOM tree excludes overlay, cursor animates, errors captured, and CDP screencast streams grid+focus", async () => {
    const sessions = await Promise.all([
      pool.createSession({ runId: "r1", agentId: "a1", agentName: "Auth Alice" }),
      pool.createSession({ runId: "r1", agentId: "a2", agentName: "Neg Bob" }),
      pool.createSession({ runId: "r1", agentId: "a3", agentName: "Scout C" }),
      pool.createSession({ runId: "r1", agentId: "a4", agentName: "Scout D" }),
    ]);

    expect(pool.listSessions().length).toBe(4);
    const [sA, sB, sC, sD] = sessions;

    // Navigate all 4 concurrently
    await Promise.all([
      navigate(sA, `${baseUrl}/login`, hub),
      navigate(sB, `${baseUrl}/login`, hub),
      navigate(sC, `${baseUrl}/login`, hub),
      navigate(sD, `${baseUrl}/dashboard`, hub), // unauthenticated -> redirects to /login
    ]);

    expect(sD.page.url()).toContain("/login");

    // Extract DOM tree & ariaSnapshot on sA
    const snapA = await extractPageSnapshot(sA.page, sA.consoleErrors, []);
    sA.lastElements = snapA.interactiveElements;
    expect(snapA.interactiveElements.length).toBe(3); // email, password, submit button
    expect(snapA.compactDomText).toContain('type="email"');
    expect(snapA.compactDomText).toContain("Sign in");
    expect(snapA.ariaText).toContain("Sign in");
    // Ensure our overlay root is NOT indexed in interactive elements
    expect(
      snapA.interactiveElements.some((el) =>
        el.selectorHint.includes("__torve")
      )
    ).toBe(false);

    // Overlay exists in DOM
    const overlayExists = await sA.page.evaluate(() =>
      Boolean(document.getElementById("__torve_overlay_root__"))
    );
    expect(overlayExists).toBe(true);

    // Context A: Valid login
    await typeElement(sA, 1, "alice@test.com", {}, hub);
    await typeElement(sA, 2, "secret123", {}, hub);

    // Verify cursor position moved from initial (24,24) before navigation resets window
    const cursorPos = (await sA.page.evaluate(() =>
      (window as any).__torveCursor?.getPosition()
    )) as { x: number; y: number } | undefined;
    expect(cursorPos).toBeDefined();
    expect(cursorPos!.x).not.toBe(24);

    await clickElement(sA, 3, hub);
    expect(sA.page.url()).toContain("/dashboard");

    const welcomeText = await sA.page.locator("#welcome").textContent();
    expect(welcomeText).toBe("Welcome Alice");

    // Context B: Invalid login (and still isolated from Context A's cookie!)
    const snapB = await extractPageSnapshot(sB.page, sB.consoleErrors, []);
    sB.lastElements = snapB.interactiveElements;
    await typeElement(sB, 1, "bob@test.com", {}, hub);
    await typeElement(sB, 2, "wrongpass", {}, hub);
    await clickElement(sB, 3, hub);
    const errText = await sB.page.locator("#err").textContent();
    expect(errText).toContain("Invalid email or password");

    // Verify Context B cannot access /dashboard (cookie isolation)
    await navigate(sB, `${baseUrl}/dashboard`, hub);
    expect(sB.page.url()).toContain("/login");

    // Context A: Switch screencast to focus mode (high-res)
    await pool.setFocusSession(sA.sessionId);
    expect(sA.mode).toBe("focus");
    expect(sB.mode).toBe("grid");

    // Context A: Vision coordinate fallback click on canvas
    const canvasBox = await sA.page.locator("#target-canvas").boundingBox();
    expect(canvasBox).not.toBeNull();
    await clickCoords(
      sA,
      Math.round(canvasBox!.x + canvasBox!.width / 2),
      Math.round(canvasBox!.y + canvasBox!.height / 2),
      "click canvas",
      hub
    );
    const canvasStatus = await sA.page.locator("#canvas-status").textContent();
    expect(canvasStatus).toBe("canvas-clicked");

    // Context A: Trigger JS console error + HTTP 500 fetch
    await sA.page.locator("#boom-btn").click();
    await sA.page.waitForTimeout(450);
    expect(sA.consoleErrors.some((e) => e.includes("Boom JS error"))).toBe(true);
    expect(sA.networkErrors.some((e) => e.status === 500)).toBe(true);

    // Verify Adaptive CDP Screencast frames arrived as JPEG
    expect(receivedFrames.length).toBeGreaterThan(0);
    expect(receivedFrames.every((f) => f.mimeType === "image/jpeg" && f.dataLen > 100)).toBe(
      true
    );
    expect(receivedCursors.length).toBeGreaterThan(0);

    console.log(
      `[BrowserPool E2E] sessions=4, frames=${receivedFrames.length}, focusFrames=${receivedFrames.filter((f) => f.mode === "focus").length}, gridFrames=${receivedFrames.filter((f) => f.mode === "grid").length}, cursorEvents=${receivedCursors.length}`
    );
  }, 45_000);
});
