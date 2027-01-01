import type {
  ExportFormat,
  RunAnalysis,
  RunRecord,
  TestCaseRecord,
} from "@torve-qa/shared";
import type { DbContext } from "../db/client";
import type { EvidenceRecord, EvidenceStore } from "../evidence/store";
import {
  buildRequirementTraceability,
  calculateScoreBreakdown,
  correlateRootCauses,
} from "../scoring";
import { buildReplayTimeline } from "./replay-builder";

export interface ExportResult {
  filename: string;
  mimeType: string;
  content: string;
}

export function escapeHtml(raw: unknown): string {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "report"
  );
}

async function ensureAnalysis(
  db: DbContext,
  run: RunRecord,
  testCases: TestCaseRecord[],
  evidence: EvidenceRecord[]
): Promise<RunAnalysis> {
  const existing = db.getRunAnalysis(run.id);
  if (existing) return existing;

  const scoreBreakdown = calculateScoreBreakdown(testCases, evidence);
  const traceability = buildRequirementTraceability([], testCases);
  return correlateRootCauses({
    runId: run.id,
    config: {
      projectName: run.project_name,
      targetType: run.target_type,
      executionMode: run.execution_mode,
      modelPreset: run.model_preset,
      maxParallelAgents: 4,
      credentials: [],
    },
    testCases,
    evidenceList: evidence,
    scoreBreakdown,
    traceability,
  });
}

function renderMarkdown(
  run: RunRecord,
  analysis: RunAnalysis,
  testCases: TestCaseRecord[]
): string {
  const sb = analysis.scoreBreakdown;
  const lines: string[] = [
    `# Torve QA Report — ${run.project_name}`,
    ``,
    `- **Run ID:** \`${run.id}\``,
    `- **Target URL:** ${run.target_url ?? "N/A"}`,
    `- **Execution Mode:** \`${run.execution_mode}\``,
    `- **Model Preset:** \`${run.model_preset}\``,
    `- **Total Cost:** \`$${(run.total_cost_usd ?? 0).toFixed(4)}\``,
    `- **Final Score:** **${sb.finalScore}/100**${sb.cappedByBlocker ? ` *(capped from ${sb.rawScore} by Critical Blocker)*` : ""}`,
    `- **Release Gate:** **${sb.releaseGate}**`,
    ``,
    `## Executive Summary`,
    ``,
    analysis.executiveSummary,
    ``,
  ];

  if (sb.criticalBlockers.length > 0) {
    lines.push(`> **CRITICAL BLOCKERS (${sb.criticalBlockers.length})**`);
    for (const b of sb.criticalBlockers) {
      lines.push(`> - \`${b.code}\` **${b.title}** — ${b.actual}`);
    }
    lines.push(``);
  }

  lines.push(
    `## 6-Category Weighted Score Breakdown`,
    ``,
    `| Category | Weight | Earned | Pass | Partial | Fail | Blocked |`,
    `| --- | ---: | ---: | ---: | ---: | ---: | ---: |`
  );
  for (const c of sb.categories) {
    lines.push(
      `| ${c.label} | ${c.applicable ? `${c.effectiveWeight}%` : "N/A"} | ${c.earnedPoints.toFixed(1)} | ${c.passed} | ${c.partial} | ${c.failed} | ${c.blocked} |`
    );
  }
  lines.push(``);

  if (analysis.traceability.length > 0) {
    lines.push(
      `## Requirement Traceability`,
      ``,
      `| REQ ID | Requirement | Status | Test Cases |`,
      `| --- | --- | --- | --- |`
    );
    for (const r of analysis.traceability) {
      lines.push(
        `| \`${r.requirementId}\` | ${r.text} | **${r.status.toUpperCase()}** | ${r.testCaseCodes.join(", ") || "—"} |`
      );
    }
    lines.push(``);
  }

  if (analysis.rootCauses.length > 0) {
    lines.push(`## Correlated Root Causes`, ``);
    for (const rc of analysis.rootCauses) {
      lines.push(
        `### [${rc.severity.toUpperCase()}] ${rc.title}`,
        `- **Affected Cases:** ${rc.affectedTestCases.join(", ")}`,
        `- **Agents:** ${rc.correlatedAgents.join(", ")}`,
        `- **Explanation:** ${rc.rootCauseExplanation}`,
        `- **Suggested Fix:** ${rc.suggestedFix}`,
        ``
      );
    }
  }

  lines.push(
    `## Prioritized Improvement Roadmap`,
    ``,
    `### P0 — Fix Immediately`,
    ...(analysis.roadmap.p0.length > 0
      ? analysis.roadmap.p0.map((i) => `- **${i.title}** (${i.linkedTestCases.join(", ")}) — ${i.reason}`)
      : [`- None`]),
    ``,
    `### P1 — Before Release`,
    ...(analysis.roadmap.p1.length > 0
      ? analysis.roadmap.p1.map((i) => `- **${i.title}** (${i.linkedTestCases.join(", ")}) — ${i.reason}`)
      : [`- None`]),
    ``,
    `### P2 — Polish`,
    ...(analysis.roadmap.p2.length > 0
      ? analysis.roadmap.p2.map((i) => `- **${i.title}** (${i.linkedTestCases.join(", ")}) — ${i.reason}`)
      : [`- None`]),
    ``,
    `## Test Case Execution Matrix`,
    ``,
    `| Code | Title | Category | Agent | Status | Severity | Actual |`,
    `| --- | --- | --- | --- | --- | --- | --- |`
  );

  for (const tc of testCases) {
    const actualClean = (tc.actual ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
    lines.push(
      `| \`${tc.code}\` | ${tc.title} | ${tc.category} | ${tc.agent_type} | **${tc.status.toUpperCase()}** | ${tc.severity ?? "—"} | ${actualClean} |`
    );
  }

  return lines.join("\n");
}

function renderHtml(
  run: RunRecord,
  analysis: RunAnalysis,
  testCases: TestCaseRecord[],
  evidence: EvidenceRecord[],
  evidenceStore: EvidenceStore
): string {
  const sb = analysis.scoreBreakdown;
  const gateColor =
    sb.releaseGate === "READY"
      ? "#10b981"
      : sb.releaseGate === "BLOCKED"
        ? "#f43f5e"
        : "#f59e0b";

  // Embed up to 24 key JPEG screenshots (prioritizing fail/partial cases first)
  const tcById = new Map(testCases.map((t) => [t.id, t]));
  const shotRecords = evidence
    .filter((e) => e.type === "screenshot")
    .sort((a, b) => {
      const sa = a.test_case_id ? tcById.get(a.test_case_id)?.status : "";
      const sbStat = b.test_case_id ? tcById.get(b.test_case_id)?.status : "";
      const rank = (st: string | undefined) =>
        st === "fail" ? 0 : st === "partial" ? 1 : 2;
      return rank(sa) - rank(sbStat);
    })
    .slice(0, 24);

  const embeddedShots: Array<{ code: string; label: string; dataUrl: string }> = [];
  for (const shot of shotRecords) {
    const file = evidenceStore.readArtifactFile(shot);
    if (!file) continue;
    const tcCode = shot.test_case_id
      ? tcById.get(shot.test_case_id)?.code ?? "RUN"
      : "RUN";
    embeddedShots.push({
      code: tcCode,
      label: shot.id,
      dataUrl: `data:image/jpeg;base64,${file.buffer.toString("base64")}`,
    });
  }

  const categoryRowsHtml = sb.categories
    .map((c) => {
      const pct =
        c.applicable && c.effectiveWeight > 0
          ? Math.round((c.earnedPoints / c.effectiveWeight) * 100)
          : 0;
      return `<tr>
        <td>${escapeHtml(c.label)}</td>
        <td class="mono">${c.applicable ? `${c.effectiveWeight}%` : "N/A"}</td>
        <td class="mono">${c.earnedPoints.toFixed(1)}</td>
        <td><div class="bar"><div class="fill" style="width:${c.applicable ? pct : 0}%"></div></div></td>
        <td class="mono">${c.passed}/${c.partial}/${c.failed}/${c.blocked}</td>
      </tr>`;
    })
    .join("");

  const tcRowsHtml = testCases
    .map(
      (tc) => `<tr data-status="${escapeHtml(tc.status)}" data-cat="${escapeHtml(tc.category)}">
        <td class="mono accent">${escapeHtml(tc.code)}</td>
        <td><strong>${escapeHtml(tc.title)}</strong>${tc.target_route ? `<div class="sub mono">${escapeHtml(tc.target_route)}</div>` : ""}</td>
        <td class="mono">${escapeHtml(tc.category)}</td>
        <td class="mono">${escapeHtml(tc.agent_type)}</td>
        <td><span class="badge st-${escapeHtml(tc.status)}">${escapeHtml(tc.status.toUpperCase())}</span></td>
        <td class="mono">${escapeHtml(tc.severity ?? "—")}</td>
        <td>${escapeHtml(tc.actual ?? "")}</td>
      </tr>`
    )
    .join("");

  const shotsHtml = embeddedShots
    .map(
      (s) => `<figure class="shot">
        <img src="${s.dataUrl}" alt="${escapeHtml(s.code)}" onclick="openLightbox(this.src)" />
        <figcaption class="mono">${escapeHtml(s.code)} · ${escapeHtml(s.label)}</figcaption>
      </figure>`
    )
    .join("");

  const rootCauseHtml = analysis.rootCauses
    .map(
      (rc) => `<div class="card">
        <div class="row-between">
          <strong>${escapeHtml(rc.title)}</strong>
          <span class="badge st-fail">${escapeHtml(rc.severity.toUpperCase())}</span>
        </div>
        <p class="sub">${escapeHtml(rc.rootCauseExplanation)}</p>
        <p class="fix">Fix: ${escapeHtml(rc.suggestedFix)}</p>
        <div class="sub mono">Agents: ${escapeHtml(rc.correlatedAgents.join(", "))} · Cases: ${escapeHtml(rc.affectedTestCases.join(", "))}</div>
      </div>`
    )
    .join("");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Torve QA Report — ${escapeHtml(run.project_name)}</title>
<style>
  :root { color-scheme: dark; }
  body { margin:0; font-family: system-ui, -apple-system, sans-serif; background:#090b0f; color:#e6e9ef; padding:28px; }
  .wrap { max-width: 1180px; margin: 0 auto; }
  .mono { font-family: ui-monospace, Consolas, monospace; }
  .accent { color: #34d399; font-weight: 600; }
  .sub { color: #8c96a8; font-size: 12px; margin-top: 4px; }
  .fix { color: #a7f3d0; font-size: 12px; margin-top: 6px; }
  .header { display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:16px; border-bottom:1px solid #1c212b; padding-bottom:18px; margin-bottom:22px; }
  .score { font-size:44px; font-weight:800; line-height:1; }
  .gate { display:inline-block; padding:5px 12px; border-radius:999px; font-size:12px; font-weight:700; border:1px solid ${gateColor}; color:${gateColor}; background:rgba(255,255,255,0.03); }
  .card { background:#0e1117; border:1px solid #1c212b; border-radius:8px; padding:16px; margin-bottom:16px; }
  .row-between { display:flex; justify-content:space-between; align-items:center; gap:12px; }
  table { width:100%; border-collapse:collapse; font-size:12px; }
  th, td { text-align:left; padding:9px 10px; border-bottom:1px solid #171b24; vertical-align:top; }
  th { font-size:10px; text-transform:uppercase; letter-spacing:0.06em; color:#667085; background:#0b0e13; }
  .bar { width:120px; height:7px; background:#1a202c; border-radius:4px; overflow:hidden; }
  .fill { height:100%; background:${gateColor}; }
  .badge { font-size:10px; font-weight:700; padding:2px 6px; border-radius:4px; border:1px solid #2a3242; }
  .st-pass { color:#34d399; border-color:#10b98166; background:#10b98118; }
  .st-fail { color:#fda4af; border-color:#f43f5e66; background:#f43f5e18; }
  .st-partial { color:#fcd34d; border-color:#f59e0b66; background:#f59e0b18; }
  .st-blocked { color:#94a3b8; border-color:#47556966; background:#47556918; }
  .filters { display:flex; gap:8px; margin-bottom:12px; flex-wrap:wrap; }
  .filters button { background:#131822; color:#cfd6e3; border:1px solid #232936; border-radius:4px; padding:5px 10px; font-size:11px; cursor:pointer; }
  .filters button.active { border-color:#10b981; color:#34d399; }
  .shots { display:grid; grid-template-columns:repeat(auto-fill, minmax(240px, 1fr)); gap:12px; }
  .shot { margin:0; background:#090b0f; border:1px solid #1c212b; border-radius:6px; overflow:hidden; }
  .shot img { width:100%; display:block; cursor:zoom-in; }
  .shot figcaption { padding:6px 8px; font-size:10px; color:#8c96a8; }
  #lb { position:fixed; inset:0; background:rgba(0,0,0,0.88); display:none; align-items:center; justify-content:center; padding:20px; z-index:99; }
  #lb img { max-width:95vw; max-height:92vh; border-radius:6px; border:1px solid #334155; }
  @media print {
    body { background:#fff; color:#111; padding:12px; }
    .card, .shot { background:#fff; border-color:#ddd; }
    th { background:#f3f4f6; color:#374151; }
    .filters, #lb { display:none !important; }
  }
</style>
</head>
<body>
<div class="wrap">
  <div class="header">
    <div>
      <div class="mono" style="font-size:11px;color:#34d399;">TORVE QA · AUDIT REPORT</div>
      <h1 style="margin:4px 0;">${escapeHtml(run.project_name)}</h1>
      <div class="sub mono">Run ${escapeHtml(run.id)} · ${escapeHtml(run.target_url ?? "N/A")} · Mode: ${escapeHtml(run.execution_mode)} · Cost: $${(run.total_cost_usd ?? 0).toFixed(4)}</div>
    </div>
    <div style="text-align:right;">
      <div class="score mono">${sb.finalScore}<span style="font-size:16px;color:#6e788c;">/100</span></div>
      <div style="margin-top:8px;"><span class="gate mono">${escapeHtml(sb.releaseGate)}</span></div>
      ${sb.cappedByBlocker ? `<div class="sub" style="color:#fda4af;">Capped from ${sb.rawScore} due to Critical Blocker</div>` : ""}
    </div>
  </div>

  <div class="card">
    <h2 style="margin:0 0 8px;font-size:14px;">Executive Summary</h2>
    <p style="margin:0;font-size:13px;line-height:1.5;">${escapeHtml(analysis.executiveSummary)}</p>
  </div>

  <div class="card">
    <h2 style="margin:0 0 10px;font-size:14px;">6-Category Weighted Score Breakdown</h2>
    <table>
      <thead><tr><th>Category</th><th>Weight</th><th>Earned</th><th>Progress</th><th>P / Pa / F / B</th></tr></thead>
      <tbody>${categoryRowsHtml}</tbody>
    </table>
  </div>

  ${rootCauseHtml ? `<h2 style="font-size:14px;margin:20px 0 10px;">Correlated Root Causes</h2>${rootCauseHtml}` : ""}

  <div class="card">
    <h2 style="margin:0 0 10px;font-size:14px;">Test Case Execution Matrix (${testCases.length})</h2>
    <div class="filters">
      <button class="active" onclick="filterStatus('all', this)">All</button>
      <button onclick="filterStatus('pass', this)">Pass</button>
      <button onclick="filterStatus('partial', this)">Partial</button>
      <button onclick="filterStatus('fail', this)">Fail</button>
      <button onclick="filterStatus('blocked', this)">Blocked</button>
    </div>
    <table id="tc-table">
      <thead><tr><th>Code</th><th>Title</th><th>Category</th><th>Agent</th><th>Status</th><th>Severity</th><th>Actual</th></tr></thead>
      <tbody>${tcRowsHtml}</tbody>
    </table>
  </div>

  ${embeddedShots.length > 0 ? `<div class="card"><h2 style="margin:0 0 12px;font-size:14px;">Embedded Proof Screenshots (${embeddedShots.length})</h2><div class="shots">${shotsHtml}</div></div>` : ""}
</div>
<div id="lb" onclick="this.style.display='none'"><img id="lb-img" alt="Screenshot preview" /></div>
<script>
  function filterStatus(status, btn) {
    document.querySelectorAll('.filters button').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    document.querySelectorAll('#tc-table tbody tr').forEach(tr => {
      tr.style.display = (status === 'all' || tr.dataset.status === status) ? '' : 'none';
    });
  }
  function openLightbox(src) {
    document.getElementById('lb-img').src = src;
    document.getElementById('lb').style.display = 'flex';
  }
</script>
</body>
</html>`;
}

export async function exportRunReport(params: {
  db: DbContext;
  evidenceStore: EvidenceStore;
  runId: string;
  format: ExportFormat;
}): Promise<ExportResult> {
  const { db, evidenceStore, runId, format } = params;
  const run = db.getRun(runId);
  if (!run) {
    throw new Error(`Run not found: ${runId}`);
  }
  const testCases = db.listTestCases(runId);
  const evidence = evidenceStore.listByRun(runId);
  const analysis = await ensureAnalysis(db, run, testCases, evidence);
  const slug = slugify(run.project_name);

  if (format === "json") {
    const replay = buildReplayTimeline(db, runId);
    const payload = {
      schemaVersion: "1.0",
      exportedAt: new Date().toISOString(),
      run,
      analysis,
      testCases,
      evidence: evidence.map((e) => ({
        id: e.id,
        testCaseId: e.test_case_id,
        type: e.type,
        metadata: e.metadata_json ? JSON.parse(e.metadata_json) : null,
        createdAt: e.created_at,
      })),
      replaySummary: {
        totalDurationMs: replay.totalDurationMs,
        agentCount: replay.agents.length,
        frameCount: replay.frames.length,
      },
    };
    return {
      filename: `torve-qa-${slug}-${run.id}.json`,
      mimeType: "application/json; charset=utf-8",
      content: JSON.stringify(payload, null, 2),
    };
  }

  if (format === "md") {
    return {
      filename: `torve-qa-${slug}-${run.id}.md`,
      mimeType: "text/markdown; charset=utf-8",
      content: renderMarkdown(run, analysis, testCases),
    };
  }

  return {
    filename: `torve-qa-${slug}-${run.id}.html`,
    mimeType: "text/html; charset=utf-8",
    content: renderHtml(run, analysis, testCases, evidence, evidenceStore),
  };
}
