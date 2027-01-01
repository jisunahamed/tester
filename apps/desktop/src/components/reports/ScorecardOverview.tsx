import { AlertOctagon } from "lucide-react";
import type { RunAnalysis, RunRecord } from "@torve-qa/shared";

interface ScorecardOverviewProps {
  run: RunRecord;
  analysis: RunAnalysis;
}

export function ScorecardOverview({ run, analysis }: ScorecardOverviewProps) {
  const sb = analysis.scoreBreakdown;
  const ringRadius = 46;
  const circumference = 2 * Math.PI * ringRadius;
  const offset = circumference - (sb.finalScore / 100) * circumference;
  const gateColor =
    sb.releaseGate === "READY"
      ? "#10b981"
      : sb.releaseGate === "BLOCKED"
        ? "#f43f5e"
        : "#f59e0b";

  return (
    <div className="space-y-4">
      {/* Top Score Ring + Counters */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="flex items-center gap-5 rounded-xl border border-[rgba(134,239,172,0.09)] bg-[#0E1812] p-5 lg:col-span-5">
          <div className="relative h-28 w-28 shrink-0">
            <div
              className="pointer-events-none absolute inset-2 rounded-full blur-xl opacity-30"
              style={{ backgroundColor: gateColor }}
            />
            <svg viewBox="0 0 120 120" className="relative h-full w-full -rotate-90">
              <circle
                cx="60"
                cy="60"
                r={ringRadius}
                stroke="#14231B"
                strokeWidth="10"
                fill="none"
              />
              <circle
                cx="60"
                cy="60"
                r={ringRadius}
                stroke={gateColor}
                strokeWidth="10"
                strokeLinecap="round"
                fill="none"
                strokeDasharray={circumference}
                strokeDashoffset={offset}
              />
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center">
              <span className="font-mono text-2xl font-bold text-white">
                {sb.finalScore}
              </span>
              <span className="font-mono text-[10px] text-[#5A7365]">/100</span>
            </div>
          </div>

          <div className="space-y-2">
            <span
              className="inline-block rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-bold uppercase"
              style={{
                borderColor: `${gateColor}66`,
                color: gateColor,
                backgroundColor: `${gateColor}18`,
              }}
            >
              {sb.releaseGate === "NEEDS_FIXES"
                ? "NEEDS FIXES"
                : sb.releaseGate}
            </span>
            {sb.cappedByBlocker && (
              <div className="text-[11px] text-rose-300">
                Capped from {sb.rawScore} by Critical Blocker
              </div>
            )}
            <div className="font-mono text-[11px] text-[#93AB9D]">
              Cost: ${(run.total_cost_usd ?? 0).toFixed(4)}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2 sm:grid-cols-5 lg:col-span-7">
          {[
            { label: "Pass", val: sb.totals.passed, cls: "text-emerald-300" },
            { label: "Partial", val: sb.totals.partial, cls: "text-amber-300" },
            { label: "Fail", val: sb.totals.failed, cls: "text-rose-300" },
            { label: "Blocked", val: sb.totals.blocked, cls: "text-[#94a3b8]" },
            { label: "Flaky", val: sb.totals.flaky, cls: "text-sky-300" },
          ].map((stat) => (
            <div
              key={stat.label}
              className="flex flex-col items-center justify-center rounded-xl border border-[rgba(134,239,172,0.09)] bg-[#0E1812] p-3"
            >
              <span className={`font-mono text-2xl font-bold ${stat.cls}`}>
                {stat.val}
              </span>
              <span className="mt-1 font-mono text-[10px] uppercase tracking-wider text-[#5A7365]">
                {stat.label}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* Critical Blockers */}
      {sb.criticalBlockers.length > 0 && (
        <div className="space-y-2 rounded-xl border border-rose-500/40 bg-rose-500/10 p-4">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-rose-300">
            <AlertOctagon className="h-4 w-4" />
            Critical Blockers ({sb.criticalBlockers.length})
          </div>
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
            {sb.criticalBlockers.map((b) => (
              <div
                key={b.testCaseId}
                className="rounded border border-rose-500/30 bg-[#09100C] px-3 py-2 text-xs"
              >
                <div className="font-mono text-[10px] font-bold text-rose-300">
                  {b.code} · {b.category}
                </div>
                <div className="mt-0.5 font-medium text-white">{b.title}</div>
                <div className="mt-0.5 text-[11px] text-rose-100/80">
                  {b.actual}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Executive Summary */}
      <div className="rounded-xl border border-[rgba(134,239,172,0.09)] bg-[#0E1812] p-4">
        <div className="text-[10px] font-semibold uppercase tracking-wider text-[#5A7365]">
          Executive Summary
        </div>
        <p className="mt-1.5 text-xs leading-relaxed text-[#E7F2EB]">
          {analysis.executiveSummary}
        </p>
      </div>

      {/* 6-Category Weighted Breakdown */}
      <div className="rounded-xl border border-[rgba(134,239,172,0.09)] bg-[#0E1812] p-4">
        <div className="mb-3 text-[10px] font-semibold uppercase tracking-wider text-[#5A7365]">
          6-Category Weighted Score Breakdown
        </div>
        <div className="space-y-3">
          {sb.categories.map((cat) => {
            const pct =
              cat.applicable && cat.effectiveWeight > 0
                ? Math.round((cat.earnedPoints / cat.effectiveWeight) * 100)
                : 0;
            return (
              <div key={cat.key} className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-[#E7F2EB]">
                    {cat.label}
                  </span>
                  <span className="font-mono text-[11px] text-[#93AB9D]">
                    {cat.applicable
                      ? `${cat.earnedPoints.toFixed(1)} / ${cat.effectiveWeight.toFixed(1)} pts (${pct}%)`
                      : "N/A (redistributed)"}
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded bg-[#181e29]">
                  <div
                    className={`h-full transition-all ${
                      !cat.applicable
                        ? "bg-[#262f40]"
                        : pct >= 85
                          ? "bg-emerald-500"
                          : pct >= 60
                            ? "bg-amber-400"
                            : "bg-rose-500"
                    }`}
                    style={{ width: `${cat.applicable ? pct : 0}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
