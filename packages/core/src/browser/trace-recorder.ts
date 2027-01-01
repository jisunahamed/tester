import { randomUUID } from "node:crypto";
import { mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import type { TraceRecordingMode } from "@torve-qa/shared";
import type { BrowserContext } from "patchright";
import type { EvidenceRecord, EvidenceStore } from "../evidence/store";

export class TraceRecorder {
  private started = false;

  constructor(
    private readonly context: BrowserContext,
    private readonly mode: TraceRecordingMode = "always"
  ) {}

  async start(): Promise<void> {
    if (this.mode === "off" || this.started) return;
    try {
      await this.context.tracing.start({
        screenshots: true,
        snapshots: true,
        sources: false,
      });
      this.started = true;
    } catch {
      // Ignore if tracing isn't supported in a specific context
    }
  }

  async stopAndSave(params: {
    runId: string;
    testCaseId: string;
    evidenceStore: EvidenceStore;
    status: string;
  }): Promise<EvidenceRecord | null> {
    if (!this.started) return null;
    this.started = false;

    const shouldKeep =
      this.mode === "always" ||
      (this.mode === "on_failure" && params.status !== "pass");

    if (!shouldKeep) {
      await this.context.tracing.stop().catch(() => {});
      return null;
    }

    const id = `ev_${randomUUID().slice(0, 10)}`;
    const safeRun = params.runId.replace(/[^a-zA-Z0-9._-]/g, "_");
    const safeTc = params.testCaseId.replace(/[^a-zA-Z0-9._-]/g, "_");
    const runDir = join(params.evidenceStore.baseDir, safeRun);
    mkdirSync(runDir, { recursive: true });
    const zipPath = join(runDir, `trace-${safeTc}-${id}.zip`);

    try {
      await this.context.tracing.stop({ path: zipPath });
      const sizeBytes = statSync(zipPath).size;
      const createdAt = new Date().toISOString();
      const metadataJson = JSON.stringify({
        label: `trace-${safeTc}`,
        mimeType: "application/zip",
        bytes: sizeBytes,
      });

      // Insert into evidence table via EvidenceStore's underlying DB
      const dbAny = (params.evidenceStore as unknown as { db: { db: any } }).db.db;
      dbAny
        .prepare(
          `INSERT INTO evidence (id, run_id, test_case_id, type, file_path, metadata_json, created_at)
           VALUES (?, ?, ?, 'playwright_trace', ?, ?, ?)`
        )
        .run(id, params.runId, params.testCaseId, zipPath, metadataJson, createdAt);

      return {
        id,
        run_id: params.runId,
        test_case_id: params.testCaseId,
        type: "playwright_trace",
        file_path: zipPath,
        metadata_json: metadataJson,
        created_at: createdAt,
      };
    } catch {
      return null;
    }
  }
}

export function ensureTraceDir(filePath: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
}
