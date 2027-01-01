import { useEffect, useMemo, useState } from "react";
import { ChevronDown, Download, RefreshCw, Wrench, Zap } from "lucide-react";
import type {
  ReplayTimeline,
  RunAnalysis,
  RunRecord,
  TestCaseRecord,
} from "@torve-qa/shared";
import {
  fetchRunReplay,
  fetchRuns,
  getExportDownloadUrl,
  getRunAnalysis,
  rescoreRun,
} from "../lib/core";
import { EvidenceDrawer } from "../components/reports/EvidenceDrawer";
import { FixHandoffModal } from "../components/reports/FixHandoffModal";
import { ReplayPlayer } from "../components/reports/ReplayPlayer";
import { RootCausesAndRoadmap } from "../components/reports/RootCausesAndRoadmap";
import { RunDiffView } from "../components/reports/RunDiffView";
import { ScorecardOverview } from "../components/reports/ScorecardOverview";
import { SmartRetestModal } from "../components/reports/SmartRetestModal";

interface ReportsPageProps {
  coreOnline: boolean;
  activeRunId: string | null;
  onSelectRun: (runId: string) => void;
  onNavigateTestPlan?: (runId: string) => void;
  onNavigateMissionControl?: (runId: string) => void;
}

type ReportTab = "overview" | "cases" | "requirements" | "replay" | "diff";

export function ReportsPage({
  coreOnline,
  activeRunId,
  onSelectRun,
  onNavigateTestPlan,
  onNavigateMissionControl,
}: ReportsPageProps) {
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [run, setRun] = useState<RunRecord | null>(null);
  const [analysis, setAnalysis] = useState<RunAnalysis | null>(null);
  const [testCases, setTestCases] = useState<TestCaseRecord[]>([]);
  const [evidence, setEvidence] = useState<any[]>([]);
  const [replay, setReplay] = useState<ReplayTimeline | null>(null);

  const [tab, setTab] = useState<ReportTab>("overview");
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [selectedTc, setSelectedTc] = useState<TestCaseRecord | null>(null);
  const [rescoring, setRescoring] = useState(false);
  const [showSmartRetest, setShowSmartRetest] = useState(false);
  const [showFixHandoff, setShowFixHandoff] = useState(false);
  const [showExportMenu, setShowExportMenu] = useState(false);

  useEffect(() => {
    if (!coreOnline) return;
    void fetchRuns().then((list) => {
      setRuns(list);
      if (!activeRunId && list.length > 0) {
        onSelectRun(list[0].id);
      }
    });
  }, [coreOnline, activeRunId, onSelectRun]);

  useEffect(() => {
    if (!coreOnline || !activeRunId) return;
    void Promise.all([
      getRunAnalysis(activeRunId),
      fetchRunReplay(activeRunId),
    ]).then(([aRes, rRes]) => {
      setRun(aRes.run);
      setAnalysis(aRes.analysis);
      setTestCases(aRes.testCases);
      setEvidence(aRes.evidence);
      setReplay(rRes);
    });
  }, [coreOnline, activeRunId]);

  const filteredCases = useMemo(() => {
    const q = query.trim().toLowerCase();
    return testCases.filter((tc) => {
      if (statusFilter !== "all" && tc.status !== statusFilter) return false;
      if (!q) return true;
      return (
        tc.code.toLowerCase().includes(q) ||
        tc.title.toLowerCase().includes(q) ||
        (tc.actual?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [testCases, statusFilter, query]);

  async function handleRescore() {
    if (!activeRunId) return;
    setRescoring(true);
    try {
      const updated = await rescoreRun(activeRunId);
      setAnalysis(updated);
    } finally {
      setRescoring(false);
    }
  }

  if (!run || !analysis) {
    return (
      <div className="max-w-xl rounded-xl border border-[rgba(134,239,172,0.09)] bg-[#0E1812] p-6">
        <h1 className="text-lg font-semibold text-white">Reports</h1>
        <p className="mt-2 text-xs text-[#93AB9D]">
          No audit runs found yet. Create a test plan in <strong>New Audit</strong> and execute it to view scorecards, evidence proofs, and visual replay.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Single-Row Sub-Tabs & Compact Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[rgba(134,239,172,0.09)] pb-2">
        <div className="flex flex-wrap gap-1">
          {(
            [
              { key: "overview", label: "Overview" },
              { key: "cases", label: `Test Cases (${testCases.length})` },
              {
                key: "requirements",
                label: `Requirements (${analysis.traceability.length})`,
              },
              {
                key: "replay",
                label: `Replay (${replay?.frames.length ?? 0})`,
              },
              {
                key: "diff",
                label: "Compare",
              },
            ] as Array<{ key: ReportTab; label: string }>
          ).map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                tab === t.key
                  ? "bg-[#14231B] text-[#E7F2EB] ring-1 ring-[rgba(74,222,128,0.22)]"
                  : "text-[#93AB9D] hover:bg-[#0E1812] hover:text-[#E7F2EB]"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleRescore()}
            disabled={rescoring}
            title="Re-score run"
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-[rgba(134,239,172,0.12)] bg-[#0E1812] px-2.5 text-xs text-[#93AB9D] transition hover:text-[#E7F2EB]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${rescoring ? "animate-spin" : ""}`} />
          </button>

          {run.repo_path && (
            <button
              type="button"
              onClick={() => setShowSmartRetest(true)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#FBBF24]/30 bg-[#FBBF24]/10 px-2.5 text-xs font-medium text-[#FBBF24] transition hover:bg-[#FBBF24]/20"
            >
              <Zap className="h-3.5 w-3.5" />
              Smart Retest
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowFixHandoff(true)}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[rgba(134,239,172,0.16)] bg-[#0E1812] px-2.5 text-xs font-medium text-[#E7F2EB] transition hover:bg-[#14231B]"
          >
            <Wrench className="h-3.5 w-3.5 text-[#38BDF8]" />
            Fix Handoff
          </button>

          {/* Export Dropdown Menu */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setShowExportMenu((o) => !o)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#22C55E]/35 bg-[#0F2418] px-2.5 text-xs font-medium text-[#34D399] transition hover:bg-[#143020]"
            >
              <Download className="h-3.5 w-3.5" />
              Export
              <ChevronDown className="h-3 w-3" />
            </button>
            {showExportMenu && (
              <div
                className="animate-fade-in absolute right-0 top-9 z-40 w-40 overflow-hidden rounded-xl border border-[rgba(134,239,172,0.14)] bg-[#0C1510] p-1 shadow-2xl"
                onMouseLeave={() => setShowExportMenu(false)}
              >
                {(
                  [
                    { fmt: "html", label: "HTML Report" },
                    { fmt: "json", label: "JSON Bundle" },
                    { fmt: "md", label: "Markdown" },
                  ] as const
                ).map(({ fmt, label }) => (
                  <a
                    key={fmt}
                    href={getExportDownloadUrl(run.id, fmt)}
                    download
                    onClick={() => setShowExportMenu(false)}
                    className="flex items-center justify-between rounded-lg px-2.5 py-1.5 text-xs text-[#E7F2EB] transition hover:bg-[#14231B]"
                  >
                    <span>{label}</span>
                    <span className="font-mono text-[10px] uppercase text-[#5A7365]">
                      .{fmt}
                    </span>
                  </a>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Tab Content */}
      {tab === "overview" && (
        <div className="space-y-5">
          <ScorecardOverview run={run} analysis={analysis} />
          <RootCausesAndRoadmap
            rootCauses={analysis.rootCauses}
            roadmap={analysis.roadmap}
          />
        </div>
      )}

      {tab === "cases" && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search code, title, actual..."
              className="min-w-[220px] rounded border border-[rgba(134,239,172,0.14)] bg-[#0E1812] px-3 py-1.5 text-xs text-white"
            />
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded border border-[rgba(134,239,172,0.14)] bg-[#0E1812] px-2.5 py-1.5 font-mono text-[11px] text-[#E7F2EB]"
            >
              <option value="all">All Statuses</option>
              <option value="pass">Pass</option>
              <option value="partial">Partial</option>
              <option value="fail">Fail</option>
              <option value="blocked">Blocked</option>
            </select>
          </div>

          <div className="overflow-x-auto rounded-xl border border-[rgba(134,239,172,0.09)] bg-[#0E1812]">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[rgba(134,239,172,0.09)] bg-[#080E0B] text-[10px] font-semibold uppercase tracking-wider text-[#5A7365]">
                  <th className="px-3 py-2.5">Code</th>
                  <th className="px-3 py-2.5">Title</th>
                  <th className="px-3 py-2.5">Agent</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-3 py-2.5">Severity</th>
                  <th className="px-3 py-2.5">Actual</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[rgba(134,239,172,0.06)]">
                {filteredCases.map((tc) => (
                  <tr
                    key={tc.id}
                    onClick={() => setSelectedTc(tc)}
                    className="cursor-pointer hover:bg-[#14231B]"
                  >
                    <td className="px-3 py-2.5 font-mono font-semibold text-emerald-300">
                      {tc.code}
                    </td>
                    <td className="px-3 py-2.5 font-medium text-white">
                      {tc.title}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-[10px] text-[#93AB9D]">
                      {tc.agent_type}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-[10px] uppercase">
                      <span
                        className={
                          tc.status === "pass"
                            ? "text-emerald-300"
                            : tc.status === "fail"
                              ? "text-rose-300"
                              : tc.status === "partial"
                                ? "text-amber-300"
                                : "text-[#94a3b8]"
                        }
                      >
                        {tc.status}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 font-mono text-[10px] text-[#93AB9D]">
                      {tc.severity ?? "—"}
                    </td>
                    <td className="max-w-xs truncate px-3 py-2.5 text-[#93AB9D]">
                      {tc.actual ?? ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === "requirements" && (
        <div className="overflow-x-auto rounded-xl border border-[rgba(134,239,172,0.09)] bg-[#0E1812]">
          {analysis.traceability.length === 0 ? (
            <p className="p-6 text-xs text-[#5A7365]">
              No PRD requirement IDs mapped to this run.
            </p>
          ) : (
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[rgba(134,239,172,0.09)] bg-[#080E0B] text-[10px] font-semibold uppercase tracking-wider text-[#5A7365]">
                  <th className="px-3 py-2.5">REQ ID</th>
                  <th className="px-3 py-2.5">Requirement</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-3 py-2.5">Linked Cases</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[rgba(134,239,172,0.06)]">
                {analysis.traceability.map((r) => (
                  <tr key={r.requirementId}>
                    <td className="px-3 py-2.5 font-mono text-emerald-300">
                      {r.requirementId}
                    </td>
                    <td className="px-3 py-2.5 text-[#E7F2EB]">{r.text}</td>
                    <td className="px-3 py-2.5 font-mono text-[10px] uppercase">
                      {r.status}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-[10px] text-[#93AB9D]">
                      {r.testCaseCodes.join(", ") || "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {tab === "replay" && replay && <ReplayPlayer timeline={replay} />}

      {tab === "diff" && (
        <RunDiffView runs={runs} initialTargetRunId={activeRunId} />
      )}

      {showFixHandoff && run && (
        <FixHandoffModal
          runId={run.id}
          repoPath={run.repo_path}
          onClose={() => setShowFixHandoff(false)}
        />
      )}

      {showSmartRetest && run && (
        <SmartRetestModal
          baseRunId={run.id}
          onClose={() => setShowSmartRetest(false)}
          onCreatedPlan={(newRunId) => {
            setShowSmartRetest(false);
            onSelectRun(newRunId);
            onNavigateTestPlan?.(newRunId);
          }}
          onStartedRun={(newRunId) => {
            setShowSmartRetest(false);
            onSelectRun(newRunId);
            onNavigateMissionControl?.(newRunId);
          }}
        />
      )}

      {selectedTc && (
        <EvidenceDrawer
          testCase={selectedTc}
          evidence={evidence}
          onClose={() => setSelectedTc(null)}
        />
      )}
    </div>
  );
}
