import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WsEvent } from "@torve-qa/shared";
import { getDb } from "../../db/client";
import { EvidenceStore } from "../../evidence/store";
import { WsHub } from "../../ws/hub";
import {
  createOsDesktopTools,
  DesktopStreamer,
  type OsDesktopDriver,
  WindowsPowerShellOsDriver,
} from "../index";

const FAKE_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9,
]).toString("base64");

describe("Step 11: Windows Native OS Computer Use & Live Desktop Streaming", () => {
  test("Mock OsDesktopDriver + hybrid tools emit cursor telemetry, persist agent_events, save screenshot, and stream grid/focus JPEG frames", async () => {
    const dir = mkdtempSync(join(tmpdir(), "torve-qa-os-"));
    const db = getDb(join(dir, "os.sqlite"));
    const evidenceStore = new EvidenceStore(db);
    const hub = new WsHub();

    db.db
      .prepare(
        `INSERT INTO runs (id, project_name, target_type, execution_mode, model_preset, status, total_cost_usd, started_at)
         VALUES ('run_os', 'OS Test', 'desktop', 'full', 'eco', 'running', 0, ?)`
      )
      .run(new Date().toISOString());
    db.db
      .prepare(
        `INSERT INTO test_cases (id, run_id, code, category, title, agent_type, priority, steps_json, expected, status)
         VALUES ('tc_os_1', 'run_os', 'TC_OS_01', 'functional', 'OS click flow', 'os_desktop', 'p0', '[]', 'Works', 'running')`
      )
      .run();

    const receivedFrames: Array<{ mode: string; sessionKind?: string; width: number }> = [];
    const receivedCursors: Array<{ x: number; y: number; action: string }> = [];

    hub.add({
      send(raw: string) {
        const ev = JSON.parse(raw) as WsEvent;
        if (ev.type === "browser:frame") {
          receivedFrames.push({
            mode: ev.payload.mode,
            sessionKind: ev.payload.sessionKind,
            width: ev.payload.width,
          });
        } else if (ev.type === "agent:cursor") {
          receivedCursors.push({
            x: ev.payload.x,
            y: ev.payload.y,
            action: ev.payload.action,
          });
        }
      },
      close() {},
    } as any);

    const clicks: Array<{ x: number; y: number }> = [];
    const mockDriver: OsDesktopDriver = {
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
        return [
          {
            handle: "123",
            pid: 456,
            processName: "installer",
            title: "Setup Wizard",
            bounds: { x: 0, y: 0, width: 800, height: 600 },
            isMinimized: false,
          },
        ];
      },
      async captureScreen(opts) {
        return {
          width: opts?.maxWidth ?? 480,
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
              name: "Next",
              bounds: { x: 400, y: 300, width: 80, height: 30 },
              cx: 440,
              cy: 315,
              isEnabled: true,
            },
          ],
          compactUiText: '[1] Button "Next" (440, 315)',
          timestamp: new Date().toISOString(),
        };
      },
      async clickAt(x, y) {
        clicks.push({ x, y });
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
    };

    const streamer = new DesktopStreamer(mockDriver, hub, {
      sessionId: "os-test-1",
      runId: "run_os",
      agentId: "os-test-1",
      agentName: "OS Desktop",
      color: "#A78BFA",
    });

    try {
      streamer.start("grid");
      await new Promise((r) => setTimeout(r, 120));
      streamer.setMode("focus");
      await new Promise((r) => setTimeout(r, 450));
      streamer.stop();

      expect(receivedFrames.some((f) => f.mode === "grid" && f.sessionKind === "os_desktop")).toBe(true);
      expect(receivedFrames.some((f) => f.mode === "focus" && f.width === 1280)).toBe(true);

      const tools = createOsDesktopTools({
        driver: mockDriver,
        streamer,
        runId: "run_os",
        testCaseId: "tc_os_1",
        agentId: "ag_os",
        agentName: "OS-Agent",
        color: "#A78BFA",
        hub,
        db,
        evidenceStore,
      });

      const byName = new Map(tools.map((t) => [t.name, t]));
      await byName.get("os_snapshot")!.execute({});
      await byName.get("os_click_element")!.execute({ index: 1 });
      await byName.get("os_click_coords")!.execute({ x: 300, y: 200, label: "canvas" });
      await byName.get("os_type_text")!.execute({ text: "hello" });
      const shotRes = (await byName.get("os_screenshot")!.execute({ label: "os_check" })) as {
        ok: boolean;
        evidenceId: string;
      };

      expect(clicks).toEqual([
        { x: 440, y: 315 },
        { x: 300, y: 200 },
      ]);
      expect(receivedCursors.length).toBe(2);
      expect(receivedCursors[0].x).toBe(440);
      expect(shotRes.ok).toBe(true);
      expect(evidenceStore.getById(shotRes.evidenceId)?.type).toBe("screenshot");

      const persistedEvents = db.db
        .query("SELECT COUNT(*) AS cnt FROM agent_events WHERE run_id = 'run_os'")
        .get() as { cnt: number };
      expect(persistedEvents.cnt).toBe(2);
    } finally {
      streamer.stop();
      db.close();
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {}
    }
  });

  test("WindowsPowerShellOsDriver blocks input when allowInput=false", async () => {
    const driver = new WindowsPowerShellOsDriver({ allowInput: false });
    expect((await driver.clickAt(10, 10)).ok).toBe(false);
    expect((await driver.typeText("abc")).ok).toBe(false);
    expect((await driver.pressKey("Enter")).ok).toBe(false);
    expect((await driver.scroll(10, 10, -120)).ok).toBe(false);
  });

  test("Real Windows host read-only listWindows() and captureScreen() JPEG verification", async () => {
    if (process.platform !== "win32") return;

    const driver = new WindowsPowerShellOsDriver({ allowInput: false });
    const windows = await driver.listWindows();
    expect(Array.isArray(windows)).toBe(true);
    expect(windows.length).toBeGreaterThanOrEqual(0);

    try {
      const cap = await driver.captureScreen({ maxWidth: 480, quality: 55 });
      expect(cap.mimeType).toBe("image/jpeg");
      expect(cap.width).toBeLessThanOrEqual(480);
      expect(cap.height).toBeGreaterThan(0);

      const buf = Buffer.from(cap.dataBase64, "base64");
      expect(buf[0]).toBe(0xff);
      expect(buf[1]).toBe(0xd8);

      console.log(
        `[Windows OS Real Capture] windows=${windows.length}, size=${cap.width}x${cap.height}, jpegBytes=${buf.length}`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // Windows Defender AMSI commonly blocks inline PowerShell CopyFromScreen+Base64;
      // Rust native xcap/uiautomation/enigo (src-tauri/src/os_control.rs) avoids PowerShell entirely.
      if (msg.includes("malicious content") || msg.includes("antivirus")) {
        console.log(
          `[Windows OS Real Capture] windows=${windows.length}, PowerShell captureScreen blocked by Windows Defender AMSI (expected until Rust native bridge is compiled)`
        );
        return;
      }
      throw err;
    }
  }, 25_000);
});
