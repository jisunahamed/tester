import { useEffect, useMemo, useState } from "react";
import { ArrowRight, GitBranch, TrendingDown, TrendingUp } from "lucide-react";
import type {
  RunDiffResult,
  RunRecord,
  TestCaseDiffStatus,
} from "@torve-qa/shared";
import { compareRuns } from "../../lib/core";

interface RunDiffViewProps {
  runs: RunRecord[];
  initialTargetRunId: string | null;
}

type DiffFilter =
  | "all"
  | "regressed"
  | "fixed"
  | "still_failing"
  | "newly_flaky"
  | "still_passing"
  | "added_removed";

const STATUS_BADGE: Record<TestCaseDiffStatus, string> = {
  regressed: "border-rose-500/40 bg-rose-500/15 text-rose-300",
  fixed: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
  still_failing: "border-amber-500/40 bg-amber-500/15 text-amber-300",
  newly_flaky: "border-orange-500/40 bg-orange-500/15 text-orange-300",
  added: "border-sky-500/40 bg-sky-500/15 text-sky-300",
  removed: "border-slate-500/40 bg-slate-500/15 text-slate-300",
  still_passing: "border-[rgba(134,239,172,0.14)] bg-[#14231B] text-[#93AB9D]",
  other: "border-[rgba(134,239,172,0.14)] bg-[#14231B] text-[#93AB9D]",
};

const VERDICT_STYLE: Record<RunDiffResult["verdict"], string> = {
  IMPROVED: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
  REGRESSED: "border-rose-500/40 bg-rose-500/15 text-rose-300",
  MIXED: "border-amber-500/40 bg-amber-500/15 text-amber-300",
  UNCHANGED: "border-[rgba(134,239,172,0.18)] bg-[#14231B] text-[#93AB9D]",
};

export function RunDiffView({ runs, initialTargetRunId }: RunDiffViewProps) {
  const [targetId, setTargetId] = useState<string>(
    initialTargetRunId ?? runs[0]?.id ?? ""
  );
  const [baseId, setBaseId] = useState<string>(() => {
    const tRun = runs.find((r) => r.id === (initialTargetRunId ?? runs[0]?.id));
    if (tRun?.parent_run_id) return tRun.parent_run_id;
    const other = runs.find((r) => r.id !== (initialTargetRunId ?? runs[0]?.id));
    return other?.id ?? runs[0]?.id ?? "";
  });
  const [diff, setDiff] = useState<RunDiffResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<DiffFilter>("all");

  useEffect(() => {
    if (!baseId || !targetId) return;
    setLoading(true);
    setError(null);
    void compareRuns(baseId, targetId)
      .then((res) => setDiff(res))
      .catch((err) =>
        setError(err instanceof Error ? err.message : "Failed to compare runs.")
      )
      .finally(() => setLoading(false));
  }, [baseId, targetId]);

  const filteredItems = useMemo(() => {
    if (!diff) return [];
    return diff.items.filter((item) => {
      if (filter === "all") return true;
      if (filter === "added_removed") {
        return item.diffStatus === "added" || item.diffStatus === "removed";
      }
      return item.diffStatus === filter;
    });
  }, [diff, filter]);

  if (runs.length < 2) {
    return (
      <div className="rounded-xl border border-[rgba(134,239,172,0.09)] bg-[#0E1812] p-6 text-xs text-[#93AB9D]">
        At least two runs are required to compare scores and regressions. Run a{" "}
        <strong>Smart Retest</strong> or a second audit to unlock run-to-run diff.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Run Pickers */}
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-[rgba(134,239,172,0.09)] bg-[#0E1812] p-3">
        <label className="flex items-center gap-2 text-[11px] text-[#93AB9D]">
          <span className="font-mono uppercase">Baseline</span>
          <select
            value={baseId}
            onChange={(e) => setBaseId(e.target.value)}
            className="rounded border border-[rgba(134,239,172,0.14)] bg-[#080E0B] px-2.5 py-1.5 font-mono text-[11px] text-[#E7F2EB]"
          >
            {runs.map((r) => (
              <option key={r.id} value={r.id}>
                {r.project_name} ({r.score ?? "--"}/100) · {r.id}
              </option>
            ))}
          </select>
        </label>

        <ArrowRight className="h-4 w-4 text-[#4a5263]" />

        <label className="flex items-center gap-2 text-[11px] text-[#93AB9D]">
          <span className="font-mono uppercase">Target</span>
          <select
            value={targetId}
            onChange={(e) => setTargetId(e.target.value)}
            className="rounded border border-[rgba(134,239,172,0.14)] bg-[#080E0B] px-2.5 py-1.5 font-mono text-[11px] text-[#E7F2EB]"
          >
            {runs.map((r) => (
              <option key={r.id} value={r.id}>
                {r.project_name} ({r.score ?? "--"}/100) · {r.id}
              </option>
            ))}
          </select>
        </label>
      </div>

      {error && (
        <div className="rounded border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
          {error}
        </div>
      )}

      {loading && (
        <div className="p-4 font-mono text-xs text-[#93AB9D]">
          Computing run-to-run diff...
        </div>
      )}

      {diff && !loading && (
        <>
          {/* Score Progression Banner */}
          <div className="grid grid-cols-1 gap-3 rounded-xl border border-[rgba(134,239,172,0.09)] bg-[#0E1812] p-4 md:grid-cols-4">
            <div className="md:col-span-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-2xl font-bold text-white">
                  {diff.baseRun.score ?? "--"} → {diff.targetRun.score ?? "--"}
                </span>
                <span
                  className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 font-mono text-xs font-semibold ${
                    diff.scoreDelta > 0
                      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                      : diff.scoreDelta < 0
                        ? "border-rose-500/40 bg-rose-500/10 text-rose-300"
                        : "border-[rgba(134,239,172,0.18)] bg-[#14231B] text-[#93AB9D]"
                  }`}
                >
                  {diff.scoreDelta > 0 ? (
                    <TrendingUp className="h-3.5 w-3.5" />
                  ) : diff.scoreDelta < 0 ? (
                    <TrendingDown className="h-3.5 w-3.5" />
                  ) : null}
                  {diff.scoreDelta > 0 ? `+${diff.scoreDelta}` : diff.scoreDelta}
                </span>
                <span
                  className={`rounded border px-2 py-0.5 font-mono text-[10px] font-bold uppercase ${VERDICT_STYLE[diff.verdict]}`}
                >
                  {diff.verdict}
                </span>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2 font-mono text-[10px] text-[#93AB9D]">
                <span>
                  Gate: {diff.baseRun.releaseGate ?? "--"} →{" "}
                  {diff.targetRun.releaseGate ?? "--"}
                </span>
                <span>·</span>
                <span>
                  Cost Δ: {diff.costDeltaUsd >= 0 ? "+" : ""}$
                  {diff.costDeltaUsd.toFixed(4)}
                </span>
              </div>
            </div>

            <div className="space-y-1 font-mono text-[10px] text-[#93AB9D]">
              <div className="text-[#586275]">BASE GIT</div>
              <div className="inline-flex items-center gap-1 rounded border border-[rgba(134,239,172,0.12)] bg-[#080E0B] px-2 py-1 text-[#E7F2EB]">
                <GitBranch className="h-3 w-3 text-[#5A7365]" />
                {diff.baseRun.gitBranch ?? "unknown"} @{" "}
                {diff.baseRun.gitCommit?.slice(0, 7) ?? "—"}
              </div>
            </div>

            <div className="space-y-1 font-mono text-[10px] text-[#93AB9D]">
              <div className="text-[#586275]">TARGET GIT</div>
              <div className="inline-flex items-center gap-1 rounded border border-[rgba(134,239,172,0.12)] bg-[#080E0B] px-2 py-1 text-[#E7F2EB]">
                <GitBranch className="h-3 w-3 text-emerald-400" />
                {diff.targetRun.gitBranch ?? "unknown"} @{" "}
                {diff.targetRun.gitCommit?.slice(0, 7) ?? "—"}
              </div>
            </div>
          </div>

          {/* Summary KPIs */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
            {[
              { label: "Regressed", value: diff.summary.regressed, cls: "text-rose-300" },
              { label: "Fixed", value: diff.summary.fixed, cls: "text-emerald-300" },
              { label: "Still Failing", value: diff.summary.stillFailing, cls: "text-amber-300" },
              { label: "Newly Flaky", value: diff.summary.newlyFlaky, cls: "text-orange-300" },
              { label: "Still Passing", value: diff.summary.stillPassing, cls: "text-[#E7F2EB]" },
              { label: "Added", value: diff.summary.added, cls: "text-sky-300" },
              { label: "Removed", value: diff.summary.removed, cls: "text-[#93AB9D]" },
            ].map((kpi) => (
              <div
                key={kpi.label}
                className="rounded border border-[rgba(134,239,172,0.09)] bg-[#0E1812] px-3 py-2"
              >
                <div className="text-[10px] text-[#5A7365]">{kpi.label}</div>
                <div className={`font-mono text-lg font-bold ${kpi.cls}`}>
                  {kpi.value}
                </div>
              </div>
            ))}
          </div>

          {/* 6-Category Delta Grid */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {diff.categoryDeltas.map((cat) => (
              <div
                key={cat.key}
                className="rounded border border-[rgba(134,239,172,0.09)] bg-[#0E1812] p-3"
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-[#E7F2EB]">{cat.label}</span>
                  <span
                    className={`font-mono text-[11px] font-semibold ${
                      cat.deltaPoints > 0
                        ? "text-emerald-300"
                        : cat.deltaPoints < 0
                          ? "text-rose-300"
                          : "text-[#93AB9D]"
                    }`}
                  >
                    {cat.deltaPoints > 0 ? `+${cat.deltaPoints}` : cat.deltaPoints} pts
                  </span>
                </div>
                <div className="mt-1 font-mono text-[10px] text-[#93AB9D]">
                  {cat.basePoints.toFixed(1)} → {cat.targetPoints.toFixed(1)} /{" "}
                  {cat.targetEffectiveWeight.toFixed(0)}w
                </div>
              </div>
            ))}
          </div>

          {/* Filter Pills */}
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                { key: "all", label: `All (${diff.items.length})` },
                { key: "regressed", label: `Regressed (${diff.summary.regressed})` },
                { key: "fixed", label: `Fixed (${diff.summary.fixed})` },
                { key: "still_failing", label: `Still Failing (${diff.summary.stillFailing})` },
                { key: "newly_flaky", label: `Newly Flaky (${diff.summary.newlyFlaky})` },
                { key: "still_passing", label: `Unchanged (${diff.summary.stillPassing})` },
                {
                  key: "added_removed",
                  label: `Added/Removed (${diff.summary.added + diff.summary.removed})`,
                },
              ] as Array<{ key: DiffFilter; label: string }>
            ).map((f) => (
              <button
                key={f.key}
                type="button"
                onClick={() => setFilter(f.key)}
                className={`rounded border px-2.5 py-1 font-mono text-[10px] transition ${
                  filter === f.key
                    ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-200"
                    : "border-[rgba(134,239,172,0.12)] bg-[#0E1812] text-[#93AB9D] hover:text-white"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          {/* Diff Table */}
          <div className="overflow-x-auto rounded-xl border border-[rgba(134,239,172,0.09)] bg-[#0E1812]">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[rgba(134,239,172,0.09)] bg-[#080E0B] text-[10px] font-semibold uppercase tracking-wider text-[#5A7365]">
                  <th className="px-3 py-2.5">Code</th>
                  <th className="px-3 py-2.5">Title</th>
                  <th className="px-3 py-2.5">Diff</th>
                  <th className="px-3 py-2.5">Base → Target</th>
                  <th className="px-3 py-2.5">Target Actual</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[rgba(134,239,172,0.06)]">
                {filteredItems.map((item) => (
                  <tr key={item.code} className="hover:bg-[#14231B]">
                    <td className="px-3 py-2 font-mono font-semibold text-emerald-300">
                      {item.code}
                    </td>
                    <td className="px-3 py-2 text-white">{item.title}</td>
                    <td className="px-3 py-2">
                      <span
                        className={`rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase ${STATUS_BADGE[item.diffStatus]}`}
                      >
                        {item.diffStatus.replace("_", " ")}
                      </span>
                    </td>
                    <td className="px-3 py-2 font-mono text-[10px] text-[#93AB9D]">
                      {item.baseStatus ?? "—"} → {item.targetStatus ?? "—"}
                    </td>
                    <td className="max-w-xs truncate px-3 py-2 text-[#93AB9D]">
                      {item.targetActual ?? ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
