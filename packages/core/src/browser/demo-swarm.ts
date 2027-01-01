import { randomUUID } from "node:crypto";
import type { RunController } from "../runner/run-controller";
import type { WsHub } from "../ws/hub";
import {
  clickElement,
  navigate,
  scrollPage,
  typeElement,
} from "./actions";
import { pickAgentColor } from "./cursor-overlay";
import { extractPageSnapshot } from "./dom-tree";
import type { BrowserSession, HybridBrowserPool } from "./pool";

const DEMO_AGENTS = [
  { id: "demo_auth", name: "Auth-Agent", role: "valid_login" },
  { id: "demo_fuzz", name: "Form-Fuzzer", role: "invalid_login" },
  { id: "demo_rls", name: "RLS-Guard", role: "unauth_guard" },
  { id: "demo_flow", name: "Flow-Runner", role: "signup_flow" },
  { id: "demo_ui", name: "UI-Inspector", role: "scroll_inspect" },
  { id: "demo_sec", name: "Security-Bot", role: "broken_api" },
  { id: "demo_edge", name: "Edge-Tester", role: "invalid_login" },
  { id: "demo_api", name: "API-Scout", role: "broken_api" },
  { id: "demo_req", name: "Req-Auditor", role: "valid_login" },
  { id: "demo_smoke", name: "Smoke-Agent", role: "scroll_inspect" },
] as const;

function createDemoFixtureServer() {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const url = new URL(req.url);

      if (url.pathname === "/api/login" && req.method === "POST") {
        return req.json().then((body: any) => {
          if (body.email?.includes("alice") && body.password === "torve123") {
            return new Response(JSON.stringify({ ok: true }), {
              status: 200,
              headers: {
                "Content-Type": "application/json",
                "Set-Cookie": "demo_auth=ok; Path=/; HttpOnly",
              },
            });
          }
          return new Response(
            JSON.stringify({ error: "Invalid credentials provided" }),
            {
              status: 401,
              headers: { "Content-Type": "application/json" },
            }
          );
        });
      }

      if (url.pathname === "/api/broken") {
        return new Response(JSON.stringify({ error: "Internal server error" }), {
          status: 500,
          headers: { "Content-Type": "application/json" },
        });
      }

      const layout = (title: string, body: string) =>
        new Response(
          `<!doctype html><html><head><title>${title}</title>
          <style>
            body { margin:0; font-family: system-ui, sans-serif; background:#0b0e14; color:#e6e9ef; padding:24px; }
            nav { display:flex; gap:12px; margin-bottom:20px; border-bottom:1px solid #1e2633; padding-bottom:10px; }
            nav a { color:#38bdf8; text-decoration:none; font-size:13px; }
            .card { background:#111620; border:1px solid #222a38; border-radius:8px; padding:18px; max-width:420px; }
            input { width:100%; box-sizing:border-box; margin:6px 0 12px; padding:9px 10px; background:#090b0f; border:1px solid #2a3345; color:#fff; border-radius:5px; }
            button { background:#10b981; border:0; color:#fff; padding:9px 14px; border-radius:5px; font-weight:600; cursor:pointer; }
            button.danger { background:#ef4444; }
          </style></head><body>
          <nav>
            <a href="/login">Login</a>
            <a href="/signup">Signup</a>
            <a href="/dashboard">Dashboard</a>
            <a href="/settings">Settings</a>
          </nav>
          ${body}
          </body></html>`,
          { headers: { "Content-Type": "text/html" } }
        );

      if (url.pathname === "/signup") {
        return layout(
          "Signup",
          `<div class="card"><h2>Create Account</h2>
            <form onsubmit="event.preventDefault(); document.getElementById('msg').textContent='Account created (demo)';">
              <input type="text" name="name" placeholder="Full Name" />
              <input type="email" name="email" placeholder="Work Email" />
              <input type="password" name="password" placeholder="Password" />
              <button type="submit">Create Account</button>
              <p id="msg" style="color:#34d399;font-size:12px;"></p>
            </form></div>`
        );
      }

      if (url.pathname === "/dashboard") {
        return layout(
          "Dashboard",
          `<div class="card" style="max-width:680px;"><h2>Torve Demo Dashboard</h2>
            <p style="color:#94a3b8;font-size:13px;">Active QA telemetry target with interactive controls.</p>
            <div style="display:flex;gap:10px;margin:14px 0;">
              <button onclick="document.getElementById('out').textContent='Metrics synced';">Sync Metrics</button>
              <button class="danger" onclick="console.error('Demo UI exception: chart render failed'); fetch('/api/broken');">Trigger Broken API</button>
            </div>
            <p id="out" style="color:#38bdf8;font-size:12px;"></p>
            <div style="height:600px;margin-top:24px;border-top:1px dashed #253042;padding-top:16px;color:#64748b;font-size:12px;">
              Scrollable activity table area...
            </div>
          </div>`
        );
      }

      if (url.pathname === "/settings") {
        return layout(
          "Settings",
          `<div class="card"><h2>Workspace Settings</h2>
            <input type="text" name="org" value="Torve QA Demo" />
            <button onclick="document.getElementById('saved').textContent='Settings saved';">Save Changes</button>
            <p id="saved" style="color:#34d399;font-size:12px;"></p>
          </div>`
        );
      }

      return layout(
        "Login",
        `<div class="card"><h2>Sign In</h2>
          <form id="f">
            <input type="email" name="email" placeholder="Email" />
            <input type="password" name="password" placeholder="Password" />
            <button type="submit">Sign in</button>
            <p id="err" style="color:#f87171;font-size:12px;"></p>
          </form>
          <script>
            document.getElementById('f').addEventListener('submit', async (e) => {
              e.preventDefault();
              const email = document.querySelector('input[name="email"]').value;
              const password = document.querySelector('input[name="password"]').value;
              const r = await fetch('/api/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email, password })
              });
              if (r.ok) location.href = '/dashboard';
              else { const d = await r.json(); document.getElementById('err').textContent = d.error; }
            });
          </script>
        </div>`
      );
    },
  });
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export class DemoSwarmRunner {
  private activeRunId: string | null = null;
  private fixtureServer: ReturnType<typeof createDemoFixtureServer> | null = null;
  private runnerPromise: Promise<void> | null = null;

  constructor(
    private readonly pool: HybridBrowserPool,
    private readonly runController: RunController,
    private readonly hub?: WsHub
  ) {}

  isRunning(): boolean {
    return this.activeRunId !== null;
  }

  async start(options: { count?: number; targetUrl?: string } = {}): Promise<{
    runId: string;
    sessionCount: number;
  }> {
    if (this.activeRunId) {
      await this.stop();
    }

    const sessionCount = Math.min(Math.max(options.count ?? 6, 2), 10);
    const runId = `demo_${randomUUID().slice(0, 8)}`;
    this.activeRunId = runId;

    let baseUrl = options.targetUrl?.trim();
    if (!baseUrl) {
      this.fixtureServer = createDemoFixtureServer();
      baseUrl = `http://127.0.0.1:${this.fixtureServer.port}`;
    }

    const signal = this.runController.start(runId);
    await this.pool.launch({ headless: true, maxSessions: 10 });

    const createdSessions: Array<{
      session: BrowserSession;
      meta: (typeof DEMO_AGENTS)[number];
    }> = [];
    for (let i = 0; i < sessionCount; i++) {
      const meta = DEMO_AGENTS[i];
      const session = await this.pool.createSession({
        runId,
        agentId: meta.id,
        agentName: meta.name,
        color: pickAgentColor(i),
        enableScreencast: true,
      });
      createdSessions.push({ session, meta });
    }

    const emitAction = (
      agentId: string,
      action: string,
      target?: string,
      detail?: string
    ) => {
      this.hub?.broadcast({
        type: "agent:action",
        timestamp: new Date().toISOString(),
        payload: { runId, agentId, action, target, detail },
      });
    };

    const runOneAgent = async (
      session: (typeof createdSessions)[number]["session"],
      role: string
    ) => {
      const url = baseUrl!;
      try {
        for (let loop = 0; loop < 3; loop++) {
          if (signal.aborted) break;
          await this.runController.waitIfPaused(signal);
          if (signal.aborted) break;

          if (role === "valid_login") {
            await navigate(session, `${url}/login`, this.hub);
            emitAction(session.agentId, "navigate", "/login", "Loaded login page");
            const snap = await extractPageSnapshot(session.page, [], []);
            session.lastElements = snap.interactiveElements;
            await this.runController.waitIfPaused(signal);
            await typeElement(session, 5, "alice@torve.dev", {}, this.hub).catch(() =>
              typeElement(session, 1, "alice@torve.dev", {}, this.hub)
            );
            await this.runController.waitIfPaused(signal);
            await typeElement(session, 6, "torve123", {}, this.hub).catch(() => {});
            await clickElement(session, 7, this.hub).catch(() => {});
            emitAction(session.agentId, "login", "/dashboard", "Signed in as Alice");
          } else if (role === "invalid_login") {
            await navigate(session, `${url}/login`, this.hub);
            const snap = await extractPageSnapshot(session.page, [], []);
            session.lastElements = snap.interactiveElements;
            const emailIdx = snap.interactiveElements.find((e) => e.type === "email")?.index;
            const passIdx = snap.interactiveElements.find((e) => e.type === "password")?.index;
            const btnIdx = snap.interactiveElements.find((e) => e.tag === "button")?.index;
            if (emailIdx) await typeElement(session, emailIdx, "fuzz@invalid.test", {}, this.hub);
            await this.runController.waitIfPaused(signal);
            if (passIdx) await typeElement(session, passIdx, "wrong_pass_!@#", {}, this.hub);
            if (btnIdx) await clickElement(session, btnIdx, this.hub);
            emitAction(session.agentId, "negative_auth", "/api/login", "Verified HTTP 401 rejection");
          } else if (role === "broken_api") {
            await navigate(session, `${url}/dashboard`, this.hub);
            const snap = await extractPageSnapshot(session.page, [], []);
            session.lastElements = snap.interactiveElements;
            const btn = snap.interactiveElements.find((e) =>
              e.text.toLowerCase().includes("broken")
            );
            if (btn) {
              await clickElement(session, btn.index, this.hub);
              emitAction(session.agentId, "api_probe", "/api/broken", "Captured 500 + console error");
            }
          } else if (role === "signup_flow") {
            await navigate(session, `${url}/signup`, this.hub);
            const snap = await extractPageSnapshot(session.page, [], []);
            session.lastElements = snap.interactiveElements;
            const emailIdx = snap.interactiveElements.find((e) => e.type === "email")?.index;
            if (emailIdx) await typeElement(session, emailIdx, "newuser@torve.dev", {}, this.hub);
            emitAction(session.agentId, "signup", "/signup", "Exercised account form");
          } else if (role === "scroll_inspect") {
            await navigate(session, `${url}/dashboard`, this.hub);
            await scrollPage(session, "down", 380, this.hub);
            await sleep(400, signal);
            await scrollPage(session, "up", 380, this.hub);
            emitAction(session.agentId, "ui_inspect", "/dashboard", "Checked viewport layout");
          } else {
            await navigate(session, `${url}/settings`, this.hub);
            emitAction(session.agentId, "rls_check", "/settings", "Inspected org boundary");
          }

          await sleep(700, signal);
        }
      } catch {
        // Ignore transient navigation errors during abort/stop
      }
    };

    this.runnerPromise = Promise.all(
      createdSessions.map(({ session, meta }) =>
        runOneAgent(session, meta.role)
      )
    )
      .then(async () => {
        const wasAborted = signal.aborted;
        await Promise.all(
          createdSessions.map(({ session }) =>
            this.pool.closeSession(
              session.sessionId,
              wasAborted ? "aborted" : "completed"
            )
          )
        );
        this.fixtureServer?.stop(true);
        this.fixtureServer = null;
        this.activeRunId = null;
        this.runController.complete(runId, wasAborted ? "aborted" : "completed");
      })
      .catch(() => {
        this.activeRunId = null;
      });

    return { runId, sessionCount };
  }

  async stop(): Promise<void> {
    if (!this.activeRunId && !this.runnerPromise) return;
    this.runController.abort(this.activeRunId ?? undefined);
    await this.runnerPromise?.catch(() => {});
    this.fixtureServer?.stop(true);
    this.fixtureServer = null;
    this.activeRunId = null;
    this.runnerPromise = null;
  }
}
