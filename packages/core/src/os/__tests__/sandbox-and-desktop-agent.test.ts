import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AuditConfig, TestCaseRecord, WsEvent } from "@torve-qa/shared";
import { createDefaultAgentRegistry, OsDesktopAgent } from "../../agents";
import { HybridBrowserPool } from "../../browser/pool";
import { getDb } from "../../db/client";
import { EvidenceStore } from "../../evidence/store";
import { TorveCatalog } from "../../llm/torve-catalog";
import { TorveModelRouter } from "../../llm/router";
import type { LLMRequest, LLMResponse, LLMTransport } from "../../llm/transport";
import { RunController } from "../../runner/run-controller";
import { WsHub } from "../../ws/hub";
import {
  CloudDesktopSandboxProvider,
  detectSandboxCapabilities,
  generateWsbXml,
  type DesktopSandboxProvider,
  type DesktopSandboxSession,
} from "../sandbox";

const FAKE_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0xff, 0xd9,
]).toString("base64");

function makeUsage() {
  return { promptTokens: 30, completionTokens: 15, cachedTokens: 0, totalTokens: 45 };
}

function makeTc(id: string, code: string): TestCaseRecord {
  return {
    id,
    run_id: "run_step12",
    code,
    category: "functional",
    title: `Desktop ${code}`,
    agent_type: "os_desktop",
    priority: "p0",
    steps_json: "[]",
    expected: "Installs, launches, and uninstalls cleanly.",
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

describe("Step 12: Desktop Sandboxes (.wsb / Cloud / Docker) & OsDesktopAgent", () => {
  test("generateWsbXml properly escapes XML special characters and toggles Networking", () => {
    const xml = generateWsbXml({
      hostStagingDir: "D:\\Apps & Tests\\staging",
      installerHostDir: "D:\\Apps & Tests\\installer",
      networking: false,
      memoryMb: 4096,
      logonCommand: 'powershell.exe -File "C:\\guest\\agent.ps1" -Flag & "val"',
    });

    expect(xml).toContain("<Configuration>");
    expect(xml).toContain("<MappedFolders>");
    expect(xml).toContain("<LogonCommand>");
    expect(xml).toContain("<Networking>Disable</Networking>");
    expect(xml).toContain("D:\\Apps &amp; Tests\\staging");
    expect(xml).toContain("D:\\Apps &amp; Tests\\installer");
    expect(xml).toContain("&amp;");
    expect(xml).not.toContain("Apps & Tests");
  });

  test("detectSandboxCapabilities runs cleanly and createDefaultAgentRegistry has ALL 9/9 agent types", async () => {
    const dir = mkdtempSync(join(tmpdir(), "torve-qa-caps-"));
    const db = getDb(join(dir, "caps.sqlite"));
    try {
      const caps = await detectSandboxCapabilities(db);
      expect(caps.platform).toBe(process.platform);
      expect(typeof caps.windowsSandboxAvailable).toBe("boolean");
      expect(typeof caps.dockerAvailable).toBe("boolean");
      expect(caps.recommended).toBeDefined();

      const registry = createDefaultAgentRegistry();
      const registered = registry.listRegistered().sort();
      expect(registered).toEqual([
        "api_fuzzer",
        "browser_functional",
        "cli_runner",
        "db_rls",
        "extension_runner",
        "os_desktop",
        "requirements_auditor",
        "security_hygiene",
        "ui_inspector",
      ]);

      console.log(
        `[Sandbox Caps] platform=${caps.platform}, wsb=${caps.windowsSandboxAvailable}, docker=${caps.dockerAvailable}, recommended=${caps.recommended}, agents=${registered.length}/9`
      );
    } finally {
      db.close();
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {}
    }
  });

  test("CloudDesktopSandboxProvider completes full HTTP provision -> ui-tree -> click -> screen -> exec -> destroy lifecycle", async () => {
    let deletedId = "";
    const mockCloud = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/sandboxes" && req.method === "POST") {
          return new Response(JSON.stringify({ id: "sb_cloud_01" }), {
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url.pathname === "/sandboxes/sb_cloud_01/ui-tree") {
          return new Response(
            JSON.stringify({
              screenWidth: 1280,
              screenHeight: 720,
              elements: [
                {
                  index: 1,
                  controlType: "Button",
                  name: "Install",
                  bounds: { x: 100, y: 100, width: 80, height: 30 },
                  cx: 140,
                  cy: 115,
                  isEnabled: true,
                },
              ],
            }),
            { headers: { "Content-Type": "application/json" } }
          );
        }
        if (url.pathname === "/sandboxes/sb_cloud_01/screen") {
          return new Response(
            JSON.stringify({
              width: 1280,
              height: 720,
              mimeType: "image/jpeg",
              dataBase64: FAKE_JPEG,
            }),
            { headers: { "Content-Type": "application/json" } }
          );
        }
        if (url.pathname === "/sandboxes/sb_cloud_01/input") {
          return new Response(JSON.stringify({ ok: true }), {
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url.pathname === "/sandboxes/sb_cloud_01/exec") {
          return new Response(
            JSON.stringify({ exitCode: 0, stdout: "ok", stderr: "", timedOut: false }),
            { headers: { "Content-Type": "application/json" } }
          );
        }
        if (url.pathname === "/sandboxes/sb_cloud_01" && req.method === "DELETE") {
          deletedId = "sb_cloud_01";
          return new Response(JSON.stringify({ ok: true }), {
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("not found", { status: 404 });
      },
    });

    try {
      const provider = new CloudDesktopSandboxProvider({
        provider: "e2b_compatible",
        baseUrl: `http://127.0.0.1:${mockCloud.port}`,
        apiKey: "test-key",
        timeoutSec: 60,
      });

      const session = await provider.provision({
        runId: "r1",
        testCaseId: "tc1",
        dataDir: tmpdir(),
      });
      const tree = await session.driver.getUiTree();
      expect(tree.elements.length).toBe(1);
      expect((await session.driver.clickAt(140, 115)).ok).toBe(true);
      const cap = await session.driver.captureScreen();
      expect(cap.mimeType).toBe("image/jpeg");
      const execRes = await session.execGuestCommand("echo ok");
      expect(execRes.exitCode).toBe(0);
      await session.destroy();
      expect(deletedId).toBe("sb_cloud_01");
    } finally {
      mockCloud.stop(true);
    }
  });

  test("OsDesktopAgent passes clean uninstall and downgrades dirty leftover directory to partial (medium)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "torve-qa-osagent-"));
    const installerPath = join(dir, "MockSetup.exe");
    writeFileSync(installerPath, "MZ-DUMMY-INSTALLER");

    async function runScenario(leaveDirectoryBehind: boolean) {
      const db = getDb(join(dir, leaveDirectoryBehind ? "dirty.sqlite" : "clean.sqlite"));
      db.db
        .prepare(
          `INSERT INTO runs (id, project_name, target_type, execution_mode, model_preset, status, total_cost_usd, started_at)
           VALUES ('run_step12', 'Desktop App', 'desktop', 'full', 'eco', 'running', 0, ?)`
        )
        .run(new Date().toISOString());
      const tc = makeTc(
        leaveDirectoryBehind ? "tc_dirty" : "tc_clean",
        leaveDirectoryBehind ? "TC_OS_DIRTY" : "TC_OS_CLEAN"
      );
      db.db
        .prepare(
          `INSERT INTO test_cases (id, run_id, code, category, title, agent_type, priority, steps_json, expected, status)
           VALUES (?, 'run_step12', ?, 'functional', 'Desktop test', 'os_desktop', 'p0', '[]', 'Passes', 'pending')`
        )
        .run(tc.id, tc.code);

      const hub = new WsHub();
      let framesReceived = 0;
      hub.add({
        send(raw: string) {
          const ev = JSON.parse(raw) as WsEvent;
          if (ev.type === "browser:frame") framesReceived += 1;
        },
        close() {},
      } as any);

      let destroyed = false;
      let uninstalled = false;

      const mockProvider: DesktopSandboxProvider = {
        kind: "cloud_desktop",
        async isAvailable() {
          return true;
        },
        async provision(): Promise<DesktopSandboxSession> {
          return {
            id: "mock_sb",
            kind: "cloud_desktop",
            driver: {
              kind: "mock",
              async health() {
                return {
                  available: true,
                  driver: "windows_powershell",
                  platform: "win32",
                  rustBridgeConnected: false,
                  windowCount: 1,
                };
              },
              async listWindows() {
                return [];
              },
              async captureScreen() {
                return {
                  width: 480,
                  height: 300,
                  mimeType: "image/jpeg",
                  dataBase64: FAKE_JPEG,
                };
              },
              async getUiTree() {
                return {
                  driver: "mock",
                  screenWidth: 1280,
                  screenHeight: 720,
                  elements: [
                    {
                      index: 1,
                      controlType: "Button",
                      name: "Install",
                      bounds: { x: 200, y: 200, width: 90, height: 32 },
                      cx: 245,
                      cy: 216,
                      isEnabled: true,
                    },
                  ],
                  compactUiText: '[1] Button "Install" (245, 216)',
                  timestamp: new Date().toISOString(),
                };
              },
              async clickAt() {
                return { ok: true };
              },
              async typeText() {
                return { ok: true };
              },
              async pressKey() {
                return { ok: true };
              },
              async scroll() {
                return { ok: true };
              },
            },
            async execGuestCommand(cmd: string) {
              if (cmd.includes("uninstall")) {
                uninstalled = true;
              }
              return { exitCode: 0, stdout: "ok", stderr: "", timedOut: false };
            },
            async listInstalledApps() {
              if (uninstalled) return [];
              return [
                {
                  name: "MockApp",
                  version: "1.0.0",
                  uninstallString: "mock-uninstall.exe /S",
                  installLocation: "C:\\Program Files\\MockApp",
                },
              ];
            },
            async pathExists(p: string) {
              return leaveDirectoryBehind && p.includes("MockApp");
            },
            async destroy() {
              destroyed = true;
            },
          };
        },
      };

      let step = 0;
      const transport: LLMTransport = {
        async generate(req: LLMRequest): Promise<LLMResponse> {
          step += 1;
          if (step === 1) {
            return {
              text: "snapshot",
              toolCalls: [{ toolCallId: "o1", toolName: "os_snapshot", args: {} }],
              usage: makeUsage(),
              latencyMs: 3,
              modelId: req.modelId,
            };
          }
          if (step === 2) {
            return {
              text: "click install",
              toolCalls: [{ toolCallId: "o2", toolName: "os_click_element", args: { index: 1 } }],
              usage: makeUsage(),
              latencyMs: 3,
              modelId: req.modelId,
            };
          }
          if (step === 3) {
            return {
              text: "verdict",
              toolCalls: [
                {
                  toolCallId: "o3",
                  toolName: "submit_desktop_verdict",
                  args: {
                    status: "pass",
                    actual: "Installed and launched MockApp.",
                    installLocation: "C:\\Program Files\\MockApp",
                  },
                },
              ],
              usage: makeUsage(),
              latencyMs: 3,
              modelId: req.modelId,
            };
          }
          return {
            text: "Done.",
            toolCalls: [],
            usage: makeUsage(),
            latencyMs: 3,
            modelId: req.modelId,
          };
        },
      };

      const evidenceStore = new EvidenceStore(db);
      const browserPool = new HybridBrowserPool(hub);
      const runController = new RunController(hub);
      const catalog = new TorveCatalog(db);
      const router = new TorveModelRouter({ db, catalog, transport, hub });

      const config: AuditConfig = {
        projectName: "Desktop App",
        targetType: "desktop",
        installerPath,
        uninstallCommand: "mock-uninstall.exe /S",
        executionMode: "full",
        modelPreset: "eco",
        maxParallelAgents: 1,
        credentials: [],
      };

      try {
        const agent = new OsDesktopAgent(mockProvider);
        const res = await agent.execute({
          runId: "run_step12",
          config,
          testCase: tc,
          router,
          browserPool,
          evidenceStore,
          hub,
          db,
          runController,
          signal: new AbortController().signal,
          agentId: "ag_desktop",
          agentName: "Desktop-QA",
          color: "#22D3EE",
        });

        expect(destroyed).toBe(true);
        expect(uninstalled).toBe(true);
        expect(framesReceived).toBeGreaterThan(0);

        const reportEv = evidenceStore
          .listByRun("run_step12")
          .find((e) => e.type === "os_desktop_report")!;
        const report = JSON.parse(readFileSync(reportEv.file_path, "utf8")) as {
          leftoverPathFound: boolean;
        };
        return { res, report };
      } finally {
        db.close();
      }
    }

    try {
      const clean = await runScenario(false);
      expect(clean.res.status).toBe("pass");
      expect(clean.report.leftoverPathFound).toBe(false);

      const dirty = await runScenario(true);
      expect(dirty.res.status).toBe("partial");
      expect(dirty.res.severity).toBe("medium");
      expect(dirty.report.leftoverPathFound).toBe(true);
      expect(dirty.res.actual).toContain("leftover install directory");
    } finally {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {}
    }
  });
});
