import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getDb } from "../../db/client";
import { EvidenceStore } from "../../evidence/store";
import { createCoreServer } from "../../server";
import { buildReplayTimeline, exportRunReport } from "../index";

describe("Step 9: Replay Timeline & Self-Contained Exporters", () => {
  test("builds ordered ReplayTimeline, escapes XSS in HTML, embeds base64 JPEG, exports JSON & MD, and serves HTTP endpoints", async () => {
    const dir = mkdtempSync(join(tmpdir(), "torve-qa-step9-"));
    const db = getDb(join(dir, "step9.sqlite"));
    const evidenceStore = new EvidenceStore(db);
    const srv = createCoreServer({ host: "127.0.0.1", port: 0, db });

    const runId = "run_step9_report";
    const t0 = new Date("2027-01-01T10:00:00.000Z").toISOString();
    const t1 = new Date("2027-01-01T10:00:02.500Z").toISOString();

    db.db
      .prepare(
        `INSERT INTO runs (id, project_name, target_type, target_url, execution_mode, model_preset, status, score, release_gate, total_cost_usd, started_at, finished_at)
         VALUES (?, 'Step 9 App', 'web', 'https://staging.example.test', 'full', 'balanced', 'completed', 60, 'BLOCKED', 0.042, ?, ?)`
      )
      .run(runId, t0, t1);

    db.db
      .prepare(
        `INSERT INTO test_cases (id, run_id, code, category, title, agent_type, priority, steps_json, expected, actual, status, severity, duration_ms, requirement_ids_json)
         VALUES ('tc_xss', ?, 'TC_XSS_01', 'security', 'XSS Canary Check', 'security_hygiene', 'p0', '["Send canary"]', 'Escaped', 'Reflected raw <script>alert("xss")</script>', 'fail', 'critical', 450, '["REQ_01"]')`
      )
      .run(runId);

    // Save a minimal JPEG buffer as screenshot evidence
    const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0xff, 0xd9]);
    const shotEv = evidenceStore.saveScreenshot({
      runId,
      testCaseId: "tc_xss",
      bufferOrBase64: fakeJpeg,
      label: "xss_proof",
    });

    // Seed agent_events with cursor metadata
    const insEv = db.db.prepare(
      `INSERT INTO agent_events (run_id, agent_id, agent_name, color, event_type, payload_json, timestamp)
       VALUES (?, ?, ?, ?, 'agent:action', ?, ?)`
    );
    insEv.run(
      runId,
      "ag_auth",
      "Auth-Agent",
      "#38BDF8",
      JSON.stringify({
        toolName: "browser_click",
        resultPreview: "clicked Sign in",
        testCaseId: "tc_xss",
        url: "https://staging.example.test/login",
        cursor: {
          x: 420,
          y: 385,
          action: "click",
          label: "Sign in",
          targetRect: { x: 380, y: 365, width: 80, height: 40 },
        },
      }),
      t0
    );
    insEv.run(
      runId,
      "ag_sec",
      "Security-Bot",
      "#E879F9",
      JSON.stringify({
        toolName: "xss_canary_probe",
        resultPreview: "canary reflected",
        testCaseId: "tc_xss",
      }),
      t1
    );

    try {
      // 1. Replay timeline
      const timeline = buildReplayTimeline(db, runId);
      expect(timeline.frames.length).toBe(2);
      expect(timeline.totalDurationMs).toBe(2500);
      expect(timeline.agents.length).toBe(2);
      expect(timeline.frames[0].cursor?.x).toBe(420);
      expect(timeline.frames[0].cursor?.targetRect?.width).toBe(80);
      expect(timeline.frames[0].screenshotEvidenceId).toBe(shotEv.id);
      expect(timeline.frames[0].testCaseCode).toBe("TC_XSS_01");

      // 2. HTML Export (XSS escaped + base64 JPEG embedded)
      const htmlExp = await exportRunReport({
        db,
        evidenceStore,
        runId,
        format: "html",
      });
      expect(htmlExp.content).not.toContain('<script>alert("xss")</script>');
      expect(htmlExp.content).toContain("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;");
      expect(htmlExp.content).toContain("data:image/jpeg;base64,");
      expect(htmlExp.content).toContain("BLOCKED");
      expect(htmlExp.content).toContain("6-Category Weighted Score Breakdown");

      // 3. JSON Export
      const jsonExp = await exportRunReport({
        db,
        evidenceStore,
        runId,
        format: "json",
      });
      const parsedJson = JSON.parse(jsonExp.content) as any;
      expect(parsedJson.schemaVersion).toBe("1.0");
      expect(parsedJson.testCases.length).toBe(1);
      expect(parsedJson.analysis.scoreBreakdown.releaseGate).toBe("BLOCKED");

      // 4. Markdown Export
      const mdExp = await exportRunReport({
        db,
        evidenceStore,
        runId,
        format: "md",
      });
      expect(mdExp.content).toContain("# Torve QA Report — Step 9 App");
      expect(mdExp.content).toContain("Requirement Traceability");
      expect(mdExp.content).toContain("Test Case Execution Matrix");

      // 5. HTTP Endpoints
      const replayHttp = await fetch(`http://${srv.host}:${srv.port}/api/runs/${runId}/replay`);
      expect(replayHttp.status).toBe(200);
      const replayJson = (await replayHttp.json()) as any;
      expect(replayJson.replay.frames.length).toBe(2);

      const exportHttp = await fetch(
        `http://${srv.host}:${srv.port}/api/runs/${runId}/export?format=html`
      );
      expect(exportHttp.status).toBe(200);
      expect(exportHttp.headers.get("content-type")).toContain("text/html");
      expect(exportHttp.headers.get("content-disposition")).toContain("attachment;");
    } finally {
      srv.stop();
      db.close();
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {}
    }
  });
});
