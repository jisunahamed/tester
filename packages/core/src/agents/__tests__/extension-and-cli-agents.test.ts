import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AuditConfig, TestCaseRecord } from "@torve-qa/shared";
import { HybridBrowserPool } from "../../browser/pool";
import { getDb } from "../../db/client";
import { EvidenceStore } from "../../evidence/store";
import { TorveCatalog } from "../../llm/torve-catalog";
import { TorveModelRouter } from "../../llm/router";
import type { LLMRequest, LLMResponse, LLMTransport } from "../../llm/transport";
import { RunController } from "../../runner/run-controller";
import { WsHub } from "../../ws/hub";
import { CliRunnerAgent } from "../cli-runner";
import { ExtensionRunnerAgent } from "../extension-runner";

function makeUsage() {
  return { promptTokens: 40, completionTokens: 20, cachedTokens: 0, totalTokens: 60 };
}

function makeTc(id: string, code: string, agentType: string): TestCaseRecord {
  return {
    id,
    run_id: "run_step10",
    code,
    category: "functional",
    title: `Test ${code}`,
    agent_type: agentType,
    priority: "p0",
    steps_json: "[]",
    expected: "Passes",
    actual: null,
    status: "pending",
    severity: null,
    duration_ms: null,
    depends_on_json: "[]",
    requirement_ids_json: "[]",
    requires_destructive: 0,
    target_route: null,
  };
}

describe("Step 10: Real MV3 Chrome Extension Runner & Isolated CLI Runner E2E", () => {
  let workDir = "";
  let extDir = "";
  let cliPath = "";
  let fixtureServer: ReturnType<typeof Bun.serve>;
  let targetUrl = "";

  beforeAll(() => {
    workDir = mkdtempSync(join(tmpdir(), "torve-qa-step10-"));
    extDir = join(workDir, "mv3-ext");
    const { mkdirSync } = require("node:fs") as typeof import("node:fs");
    mkdirSync(extDir, { recursive: true });

    // Create minimal real MV3 Chrome extension
    writeFileSync(
      join(extDir, "manifest.json"),
      JSON.stringify(
        {
          manifest_version: 3,
          name: "Torve Test MV3 Ext",
          version: "1.0.0",
          action: { default_popup: "popup.html" },
          background: { service_worker: "background.js" },
          content_scripts: [
            {
              matches: ["http://127.0.0.1/*", "<all_urls>"],
              js: ["content.js"],
              run_at: "document_end",
            },
          ],
          permissions: ["tabs"],
          host_permissions: ["http://127.0.0.1/*"],
        },
        null,
        2
      )
    );
    writeFileSync(
      join(extDir, "background.js"),
      "self.addEventListener('install', () => {}); self.addEventListener('activate', () => {});\n"
    );
    writeFileSync(
      join(extDir, "popup.html"),
      `<!doctype html><html><body>
        <div id="count">Count: 0</div>
        <button id="inc">Increment</button>
        <script src="popup.js"></script>
      </body></html>`
    );
    writeFileSync(
      join(extDir, "popup.js"),
      `let n = 0;
       document.getElementById('inc').addEventListener('click', () => {
         n += 1;
         document.getElementById('count').textContent = 'Count: ' + n;
       });`
    );
    writeFileSync(
      join(extDir, "content.js"),
      `(() => {
        const el = document.createElement('div');
        el.id = 'torve-ext-badge';
        el.textContent = 'Extension Active';
        document.body.appendChild(el);
      })();`
    );

    // Create sample CLI script
    cliPath = join(workDir, "sample-cli.ts");
    writeFileSync(
      cliPath,
      `import { writeFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args.includes("--help")) { console.log("Usage: sample-cli [--help|--version|greet|write|hang]"); process.exit(0); }
if (args.includes("--version")) { console.log("1.2.3"); process.exit(0); }
if (args[0] === "greet") { console.log("Hello " + (args[1] || "world") + " secret=" + (process.env.TORVE_API_KEY || "NONE")); process.exit(0); }
if (args[0] === "write") { writeFileSync(args[1] || "out.txt", "sandbox-ok"); console.log("wrote"); process.exit(0); }
if (args[0] === "hang") { await new Promise((r) => setTimeout(r, 10000)); process.exit(0); }
console.error("Unknown flag: " + args.join(" "));
process.exit(2);
`
    );

    fixtureServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        return new Response("<!doctype html><html><body><h1>Ext Host Page</h1></body></html>", {
          headers: { "Content-Type": "text/html" },
        });
      },
    });
    targetUrl = `http://127.0.0.1:${fixtureServer.port}/`;
  });

  afterAll(() => {
    fixtureServer.stop(true);
    try {
      rmSync(workDir, { recursive: true, force: true });
    } catch {}
  });

  test("ExtensionRunnerAgent loads real MV3 extension, resolves extensionId, clicks popup button, verifies content script injection", async () => {
    const db = getDb(join(workDir, "ext.sqlite"));
    db.db
      .prepare(
        `INSERT INTO runs (id, project_name, target_type, target_url, execution_mode, model_preset, status, total_cost_usd, started_at)
         VALUES ('run_step10', 'Ext E2E', 'extension', ?, 'full', 'eco', 'running', 0, ?)`
      )
      .run(targetUrl, new Date().toISOString());
    db.db
      .prepare(
        `INSERT INTO test_cases (id, run_id, code, category, title, agent_type, priority, steps_json, expected, status)
         VALUES ('tc_ext_1', 'run_step10', 'TC_EXT_01', 'functional', 'MV3 E2E', 'extension_runner', 'p0', '[]', 'Works', 'pending')`
      )
      .run();

    const hub = new WsHub();
    const browserPool = new HybridBrowserPool(hub);
    const evidenceStore = new EvidenceStore(db);
    const runController = new RunController(hub);
    const catalog = new TorveCatalog(db);

    let step = 0;
    let popupAfterClick = "";
    let contentScriptFound = false;

    const transport: LLMTransport = {
      async generate(req: LLMRequest): Promise<LLMResponse> {
        step += 1;
        if (step === 1) {
          return {
            text: "open popup",
            toolCalls: [{ toolCallId: "e1", toolName: "extension_open_popup", args: {} }],
            usage: makeUsage(),
            latencyMs: 5,
            modelId: req.modelId,
          };
        }
        if (step === 2) {
          return {
            text: "snapshot popup",
            toolCalls: [{ toolCallId: "e2", toolName: "browser_snapshot", args: {} }],
            usage: makeUsage(),
            latencyMs: 5,
            modelId: req.modelId,
          };
        }
        if (step === 3) {
          return {
            text: "click increment",
            toolCalls: [{ toolCallId: "e3", toolName: "browser_click", args: { index: 1 } }],
            usage: makeUsage(),
            latencyMs: 5,
            modelId: req.modelId,
          };
        }
        if (step === 4) {
          return {
            text: "snap after click",
            toolCalls: [{ toolCallId: "e4", toolName: "browser_snapshot", args: {} }],
            usage: makeUsage(),
            latencyMs: 5,
            modelId: req.modelId,
          };
        }
        if (step === 5) {
          // Inspect previous tool message for "Count: 1"
          const toolMsg = req.messages.filter((m) => m.role === "tool").pop();
          popupAfterClick = toolMsg ? JSON.stringify(toolMsg) : "";
          return {
            text: "check content script",
            toolCalls: [
              {
                toolCallId: "e5",
                toolName: "extension_check_content_script",
                args: { url: targetUrl, selector: "#torve-ext-badge" },
              },
            ],
            usage: makeUsage(),
            latencyMs: 5,
            modelId: req.modelId,
          };
        }
        if (step === 6) {
          const toolMsg = req.messages.filter((m) => m.role === "tool").pop();
          contentScriptFound = Boolean(
            toolMsg && JSON.stringify(toolMsg).includes('"foundSelector":true')
          );
          return {
            text: "done",
            toolCalls: [
              {
                toolCallId: "e6",
                toolName: "submit_test_verdict",
                args: { status: "pass", actual: "Popup incremented & content script injected." },
              },
            ],
            usage: makeUsage(),
            latencyMs: 5,
            modelId: req.modelId,
          };
        }
        return {
          text: "Completed.",
          toolCalls: [],
          usage: makeUsage(),
          latencyMs: 5,
          modelId: req.modelId,
        };
      },
    };

    const router = new TorveModelRouter({ db, catalog, transport, hub });
    const agent = new ExtensionRunnerAgent();
    const config: AuditConfig = {
      projectName: "Ext E2E",
      targetType: "extension",
      targetUrl,
      extensionPath: extDir,
      executionMode: "full",
      modelPreset: "eco",
      maxParallelAgents: 1,
      credentials: [],
    };

    try {
      const res = await agent.execute({
        runId: "run_step10",
        config,
        testCase: makeTc("tc_ext_1", "TC_EXT_01", "extension_runner"),
        router,
        browserPool,
        evidenceStore,
        hub,
        db,
        runController,
        signal: new AbortController().signal,
        agentId: "ag_ext",
        agentName: "Ext-Runner",
        color: "#34D399",
      });

      expect(res.status).toBe("pass");
      expect(popupAfterClick).toContain("Count: 1");
      expect(contentScriptFound).toBe(true);

      const reportEv = evidenceStore
        .listByRun("run_step10")
        .find((e) => e.type === "extension_report")!;
      expect(reportEv).toBeDefined();
      const reportJson = JSON.parse(readFileSync(reportEv.file_path, "utf8")) as {
        extensionId: string | null;
      };
      expect(reportJson.extensionId).toMatch(/^[a-p]{32}$/);
      expect(
        evidenceStore.listByRun("run_step10").some((e) => e.type === "screenshot")
      ).toBe(true);

      console.log(`[ExtensionRunner E2E] extensionId=${reportJson.extensionId}, popup=Count:1, contentScript=true`);
    } finally {
      db.close();
    }
  }, 45_000);

  test("CliRunnerAgent runs isolated baseline probes, sandboxed file I/O, timeout kill, and strips host secrets", async () => {
    const prevSecret = process.env.TORVE_API_KEY;
    process.env.TORVE_API_KEY = "sk-host-secret-must-not-leak-12345";

    const db = getDb(join(workDir, "cli.sqlite"));
    db.db
      .prepare(
        `INSERT INTO runs (id, project_name, target_type, execution_mode, model_preset, status, total_cost_usd, started_at)
         VALUES ('run_step10', 'CLI E2E', 'cli', 'full', 'eco', 'running', 0, ?)`
      )
      .run(new Date().toISOString());
    db.db
      .prepare(
        `INSERT INTO test_cases (id, run_id, code, category, title, agent_type, priority, steps_json, expected, status)
         VALUES ('tc_cli_1', 'run_step10', 'TC_CLI_01', 'functional', 'CLI E2E', 'cli_runner', 'p0', '[]', 'Works', 'pending')`
      )
      .run();

    const hub = new WsHub();
    const browserPool = new HybridBrowserPool(hub);
    const evidenceStore = new EvidenceStore(db);
    const runController = new RunController(hub);
    const catalog = new TorveCatalog(db);

    let step = 0;
    const transport: LLMTransport = {
      async generate(req: LLMRequest): Promise<LLMResponse> {
        step += 1;
        if (step === 1) {
          return {
            text: "greet",
            toolCalls: [{ toolCallId: "c1", toolName: "cli_exec", args: { args: ["greet", "Torve"] } }],
            usage: makeUsage(),
            latencyMs: 5,
            modelId: req.modelId,
          };
        }
        if (step === 2) {
          return {
            text: "write",
            toolCalls: [{ toolCallId: "c2", toolName: "cli_exec", args: { args: ["write", "result.txt"] } }],
            usage: makeUsage(),
            latencyMs: 5,
            modelId: req.modelId,
          };
        }
        if (step === 3) {
          return {
            text: "read",
            toolCalls: [{ toolCallId: "c3", toolName: "cli_read_temp_file", args: { relativePath: "result.txt" } }],
            usage: makeUsage(),
            latencyMs: 5,
            modelId: req.modelId,
          };
        }
        if (step === 4) {
          return {
            text: "timeout test",
            toolCalls: [{ toolCallId: "c4", toolName: "cli_exec", args: { args: ["hang"], timeoutMs: 400 } }],
            usage: makeUsage(),
            latencyMs: 5,
            modelId: req.modelId,
          };
        }
        return {
          text: "verdict",
          toolCalls: [
            {
              toolCallId: "c5",
              toolName: "submit_cli_verdict",
              args: { status: "pass", actual: "CLI probes, sandboxed file I/O, and timeout kill succeeded." },
            },
          ],
          usage: makeUsage(),
          latencyMs: 5,
          modelId: req.modelId,
        };
      },
    };

    const router = new TorveModelRouter({ db, catalog, transport, hub });
    const agent = new CliRunnerAgent();
    const config: AuditConfig = {
      projectName: "CLI E2E",
      targetType: "cli",
      cliCommand: `bun run "${cliPath}"`,
      executionMode: "full",
      modelPreset: "eco",
      maxParallelAgents: 1,
      credentials: [],
    };

    try {
      const res = await agent.execute({
        runId: "run_step10",
        config,
        testCase: makeTc("tc_cli_1", "TC_CLI_01", "cli_runner"),
        router,
        browserPool,
        evidenceStore,
        hub,
        db,
        runController,
        signal: new AbortController().signal,
        agentId: "ag_cli",
        agentName: "CLI-Runner",
        color: "#2DD4BF",
      });

      expect(res.status).toBe("pass");
      // Verify project root wasn't polluted with result.txt
      expect(existsSync(join(process.cwd(), "result.txt"))).toBe(false);

      const ev = evidenceStore.getById(res.evidenceIds[0])!;
      expect(ev.type).toBe("cli_transcript");
      const raw = readFileSync(ev.file_path, "utf8");
      const parsed = JSON.parse(raw) as { transcript: Array<{ command: string; exitCode: number | null; stdout: string; timedOut: boolean }> };

      // Host secret stripped from child env
      expect(raw).not.toContain("sk-host-secret-must-not-leak-12345");
      expect(parsed.transcript.some((t) => t.stdout.includes("secret=NONE"))).toBe(true);
      // Baseline unknown flag exited cleanly with 2
      expect(parsed.transcript.some((t) => t.command.includes("--torve-unknown-flag-999") && t.exitCode === 2)).toBe(true);
      // Hang timed out and was killed cleanly
      expect(parsed.transcript.some((t) => t.command.includes("hang") && t.timedOut === true)).toBe(true);

      console.log(`[CliRunner E2E] commands=${parsed.transcript.length}, secretStripped=true, timeoutKilled=true`);
    } finally {
      if (prevSecret === undefined) delete process.env.TORVE_API_KEY;
      else process.env.TORVE_API_KEY = prevSecret;
      db.close();
    }
  }, 30_000);
});
