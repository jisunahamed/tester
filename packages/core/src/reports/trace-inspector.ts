import { existsSync, readFileSync, statSync } from "node:fs";
import type {
  TraceActionEntry,
  TraceNetworkEntry,
  TraceSummary,
} from "@torve-qa/shared";
import { strFromU8, unzipSync } from "fflate";

const MAX_ITEMS = 200;

export function parseTraceSummary(
  zipFilePath: string,
  evidenceId: string
): TraceSummary {
  if (!existsSync(zipFilePath)) {
    throw new Error(`Trace zip not found: ${zipFilePath}`);
  }

  const zipSizeBytes = statSync(zipFilePath).size;
  const rawBytes = new Uint8Array(readFileSync(zipFilePath));
  const files = unzipSync(rawBytes);

  const actionsByCallId = new Map<string, TraceActionEntry>();
  const networkWaterfall: TraceNetworkEntry[] = [];
  let consoleCount = 0;
  let errorCount = 0;
  let minStart = Number.POSITIVE_INFINITY;
  let maxEnd = 0;

  for (const [name, data] of Object.entries(files)) {
    if (name.endsWith(".trace")) {
      const text = strFromU8(data);
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        let ev: Record<string, any>;
        try {
          ev = JSON.parse(line) as Record<string, any>;
        } catch {
          continue;
        }

        if (ev.type === "before" && ev.callId) {
          const start = Number(ev.startTime ?? ev.wallTime ?? 0);
          if (start > 0 && start < minStart) minStart = start;
          if (start > maxEnd) maxEnd = start;
          actionsByCallId.set(String(ev.callId), {
            title: String(ev.title ?? ev.apiName ?? ev.method ?? "action"),
            apiName: String(ev.apiName ?? ev.method ?? "pw"),
            startTimeMs: start,
            durationMs: 0,
            pageId: ev.pageId ? String(ev.pageId) : undefined,
          });
        } else if (ev.type === "after" && ev.callId) {
          const entry = actionsByCallId.get(String(ev.callId));
          const end = Number(ev.endTime ?? 0);
          if (end > maxEnd) maxEnd = end;
          if (entry) {
            if (end > 0 && entry.startTimeMs > 0) {
              entry.durationMs = Math.max(0, Math.round(end - entry.startTimeMs));
            }
            if (ev.error?.message) {
              entry.error = String(ev.error.message);
              errorCount += 1;
            }
          }
        } else if (ev.type === "console") {
          consoleCount += 1;
          if (ev.messageType === "error") errorCount += 1;
        } else if (ev.type === "event" && ev.method === "pageError") {
          errorCount += 1;
        }
      }
    } else if (name.endsWith(".network")) {
      const text = strFromU8(data);
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim() || networkWaterfall.length >= MAX_ITEMS) continue;
        try {
          const rec = JSON.parse(line) as Record<string, any>;
          const snap = rec.snapshot;
          if (!snap?.request || !snap?.response) continue;
          const started = snap.startedDateTime
            ? Date.parse(snap.startedDateTime) || 0
            : 0;
          networkWaterfall.push({
            method: String(snap.request.method ?? "GET"),
            url: String(snap.request.url ?? ""),
            status: Number(snap.response.status ?? 0),
            startTimeMs: started,
            durationMs: Math.max(0, Math.round(Number(snap.time ?? 0))),
            contentType: snap.response.content?.mimeType
              ? String(snap.response.content.mimeType)
              : undefined,
          });
        } catch {
          // ignore malformed network line
        }
      }
    }
  }

  const actions = Array.from(actionsByCallId.values()).slice(0, MAX_ITEMS);
  const totalDurationMs =
    Number.isFinite(minStart) && maxEnd >= minStart
      ? Math.round(maxEnd - minStart)
      : actions.reduce((s, a) => s + a.durationMs, 0);

  return {
    evidenceId,
    zipSizeBytes,
    totalDurationMs,
    actions,
    networkWaterfall,
    consoleCount,
    errorCount,
  };
}
