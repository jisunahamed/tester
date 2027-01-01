import type {
  ReplayAgentSummary,
  ReplayCursor,
  ReplayFrame,
  ReplayTimeline,
} from "@torve-qa/shared";
import type { DbContext } from "../db/client";

interface RawAgentEventRow {
  id: number;
  run_id: string;
  agent_id: string;
  agent_name: string;
  color: string;
  event_type: string;
  payload_json: string;
  timestamp: string;
}

interface RawEvidenceRow {
  id: string;
  test_case_id: string | null;
  type: string;
  created_at: string;
}

export function buildReplayTimeline(
  db: DbContext,
  runId: string
): ReplayTimeline {
  const events = db.db
    .query(
      `SELECT id, run_id, agent_id, agent_name, color, event_type, payload_json, timestamp
       FROM agent_events
       WHERE run_id = ?
       ORDER BY id ASC`
    )
    .all(runId) as RawAgentEventRow[];

  const testCases = db.listTestCases(runId);
  const tcById = new Map(testCases.map((t) => [t.id, t]));

  const screenshots = db.db
    .query(
      `SELECT id, test_case_id, type, created_at
       FROM evidence
       WHERE run_id = ? AND type = 'screenshot'
       ORDER BY created_at ASC`
    )
    .all(runId) as RawEvidenceRow[];

  const latestShotByTc = new Map<string, string>();
  let fallbackShotId: string | undefined;
  for (const s of screenshots) {
    fallbackShotId = s.id;
    if (s.test_case_id) {
      latestShotByTc.set(s.test_case_id, s.id);
    }
  }

  const startMs =
    events.length > 0 ? Date.parse(events[0].timestamp) || 0 : 0;

  const agentMap = new Map<string, ReplayAgentSummary>();
  const frames: ReplayFrame[] = [];
  let lastSummaryKey = "";

  for (const ev of events) {
    let payload: Record<string, unknown> = {};
    try {
      payload = JSON.parse(ev.payload_json) as Record<string, unknown>;
    } catch {
      payload = {};
    }

    const toolName =
      typeof payload.toolName === "string"
        ? payload.toolName
        : typeof payload.action === "string"
          ? payload.action
          : ev.event_type;

    const resultPreview =
      typeof payload.resultPreview === "string"
        ? payload.resultPreview
        : typeof payload.detail === "string"
          ? payload.detail
          : "";

    const summary = resultPreview
      ? `${toolName}: ${resultPreview.slice(0, 120)}`
      : toolName;

    // Deduplicate noisy back-to-back identical events from same agent
    const dedupeKey = `${ev.agent_id}|${summary}`;
    if (dedupeKey === lastSummaryKey) continue;
    lastSummaryKey = dedupeKey;

    const rawCursor = payload.cursor as Record<string, unknown> | undefined;
    let cursor: ReplayCursor | undefined;
    if (
      rawCursor &&
      typeof rawCursor.x === "number" &&
      typeof rawCursor.y === "number"
    ) {
      const rect = rawCursor.targetRect as Record<string, unknown> | undefined;
      cursor = {
        x: rawCursor.x,
        y: rawCursor.y,
        action:
          typeof rawCursor.action === "string" ? rawCursor.action : "move",
        label:
          typeof rawCursor.label === "string" ? rawCursor.label : undefined,
        targetRect:
          rect &&
          typeof rect.x === "number" &&
          typeof rect.y === "number" &&
          typeof rect.width === "number" &&
          typeof rect.height === "number"
            ? {
                x: rect.x,
                y: rect.y,
                width: rect.width,
                height: rect.height,
              }
            : undefined,
      };
    }

    const tcId =
      typeof payload.testCaseId === "string" ? payload.testCaseId : undefined;
    const tc = tcId ? tcById.get(tcId) : undefined;
    const url =
      typeof payload.url === "string"
        ? payload.url
        : typeof (payload.args as Record<string, unknown> | undefined)?.url ===
            "string"
          ? String((payload.args as Record<string, unknown>).url)
          : undefined;

    const screenshotEvidenceId =
      (tcId ? latestShotByTc.get(tcId) : undefined) ?? fallbackShotId;

    const evMs = Date.parse(ev.timestamp) || startMs;
    const relativeMs = Math.max(0, evMs - startMs);

    frames.push({
      index: frames.length,
      timestamp: ev.timestamp,
      relativeMs,
      agentId: ev.agent_id,
      agentName: ev.agent_name,
      color: ev.color,
      testCaseId: tcId,
      testCaseCode: tc?.code,
      eventType: ev.event_type,
      summary,
      url,
      cursor,
      screenshotEvidenceId,
      status: tc?.status,
    });

    const existing = agentMap.get(ev.agent_id);
    if (existing) {
      existing.eventCount += 1;
    } else {
      agentMap.set(ev.agent_id, {
        agentId: ev.agent_id,
        agentName: ev.agent_name,
        color: ev.color,
        eventCount: 1,
      });
    }
  }

  // Fallback for runs with test cases / screenshots but no recorded agent_events
  if (frames.length === 0 && testCases.length > 0) {
    for (const tc of testCases) {
      frames.push({
        index: frames.length,
        timestamp: new Date().toISOString(),
        relativeMs: frames.length * 1000,
        agentId: tc.agent_type,
        agentName: tc.agent_type,
        color:
          tc.status === "pass"
            ? "#34D399"
            : tc.status === "fail"
              ? "#F43F5E"
              : "#38BDF8",
        testCaseId: tc.id,
        testCaseCode: tc.code,
        eventType: "testcase:summary",
        summary: `${tc.code} (${tc.status.toUpperCase()}): ${tc.actual ?? tc.title}`,
        url: tc.target_route ?? undefined,
        screenshotEvidenceId: latestShotByTc.get(tc.id) ?? fallbackShotId,
        status: tc.status,
      });
    }
  }

  const totalDurationMs =
    frames.length > 0 ? frames[frames.length - 1].relativeMs : 0;

  return {
    runId,
    totalDurationMs,
    agents: Array.from(agentMap.values()),
    frames,
  };
}
