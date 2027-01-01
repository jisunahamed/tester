import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { DbContext } from "../db/client";

export interface EvidenceRecord {
  id: string;
  run_id: string;
  test_case_id: string | null;
  type: string;
  file_path: string;
  metadata_json: string | null;
  created_at: string;
}

export class EvidenceStore {
  readonly baseDir: string;

  constructor(private readonly db: DbContext) {
    this.baseDir = join(dirname(db.dbPath), "evidence");
    mkdirSync(this.baseDir, { recursive: true });
  }

  private ensureRunDir(runId: string): string {
    const safeRunId = runId.replace(/[^a-zA-Z0-9._-]/g, "_");
    const runDir = join(this.baseDir, safeRunId);
    mkdirSync(runDir, { recursive: true });
    return runDir;
  }

  saveScreenshot(params: {
    runId: string;
    testCaseId: string | null;
    bufferOrBase64: Buffer | Uint8Array | string;
    label?: string;
    metadata?: Record<string, unknown>;
  }): EvidenceRecord {
    const id = `ev_${randomUUID().slice(0, 10)}`;
    const runDir = this.ensureRunDir(params.runId);
    const safeLabel = (params.label ?? "screenshot").replace(
      /[^a-zA-Z0-9._-]/g,
      "_"
    );
    const filePath = join(runDir, `${safeLabel}_${id}.jpg`);

    const buf =
      typeof params.bufferOrBase64 === "string"
        ? Buffer.from(
            params.bufferOrBase64.replace(/^data:image\/[a-z]+;base64,/i, ""),
            "base64"
          )
        : Buffer.from(params.bufferOrBase64);

    writeFileSync(filePath, buf);

    const createdAt = new Date().toISOString();
    const metadataJson = JSON.stringify({
      label: params.label ?? "screenshot",
      mimeType: "image/jpeg",
      bytes: buf.length,
      ...(params.metadata ?? {}),
    });

    this.db.db
      .prepare(
        `INSERT INTO evidence (id, run_id, test_case_id, type, file_path, metadata_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        params.runId,
        params.testCaseId,
        "screenshot",
        filePath,
        metadataJson,
        createdAt
      );

    return {
      id,
      run_id: params.runId,
      test_case_id: params.testCaseId,
      type: "screenshot",
      file_path: filePath,
      metadata_json: metadataJson,
      created_at: createdAt,
    };
  }

  saveJsonArtifact(params: {
    runId: string;
    testCaseId: string | null;
    type: string;
    data: unknown;
    label?: string;
  }): EvidenceRecord {
    const id = `ev_${randomUUID().slice(0, 10)}`;
    const runDir = this.ensureRunDir(params.runId);
    const safeLabel = (params.label ?? params.type).replace(
      /[^a-zA-Z0-9._-]/g,
      "_"
    );
    const filePath = join(runDir, `${safeLabel}_${id}.json`);
    const content = JSON.stringify(params.data, null, 2);
    writeFileSync(filePath, content, "utf8");

    const createdAt = new Date().toISOString();
    const metadataJson = JSON.stringify({
      label: params.label ?? params.type,
      mimeType: "application/json",
      bytes: Buffer.byteLength(content, "utf8"),
    });

    this.db.db
      .prepare(
        `INSERT INTO evidence (id, run_id, test_case_id, type, file_path, metadata_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        params.runId,
        params.testCaseId,
        params.type,
        filePath,
        metadataJson,
        createdAt
      );

    return {
      id,
      run_id: params.runId,
      test_case_id: params.testCaseId,
      type: params.type,
      file_path: filePath,
      metadata_json: metadataJson,
      created_at: createdAt,
    };
  }

  listByRun(runId: string): EvidenceRecord[] {
    return this.db.db
      .query(
        `SELECT id, run_id, test_case_id, type, file_path, metadata_json, created_at
         FROM evidence
         WHERE run_id = ?
         ORDER BY created_at ASC`
      )
      .all(runId) as EvidenceRecord[];
  }

  getById(id: string): EvidenceRecord | null {
    const row = this.db.db
      .query(
        `SELECT id, run_id, test_case_id, type, file_path, metadata_json, created_at
         FROM evidence
         WHERE id = ?`
      )
      .get(id) as EvidenceRecord | null;
    return row ?? null;
  }

  readArtifactFile(record: EvidenceRecord): {
    buffer: Buffer;
    mimeType: string;
  } | null {
    const resolvedPath = resolve(record.file_path);
    const resolvedBase = resolve(this.baseDir);
    if (!resolvedPath.startsWith(resolvedBase) || !existsSync(resolvedPath)) {
      return null;
    }
    const buffer = readFileSync(resolvedPath);
    const mimeType =
      record.type === "screenshot"
        ? "image/jpeg"
        : record.type === "playwright_trace"
          ? "application/zip"
          : "application/json; charset=utf-8";
    return { buffer, mimeType };
  }
}
