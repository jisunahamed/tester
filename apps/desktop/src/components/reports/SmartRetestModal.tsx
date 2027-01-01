import { useEffect, useState } from "react";
import { Play, RefreshCw, X, Zap } from "lucide-react";
import type { SmartRetestPreview } from "@torve-qa/shared";
import { createSmartRetest, previewSmartRetest } from "../../lib/core";

interface SmartRetestModalProps {
  baseRunId: string;
  onClose: () => void;
  onCreatedPlan: (newRunId: string) => void;
  onStartedRun: (newRunId: string) => void;
}

export function SmartRetestModal({
  baseRunId,
  onClose,
  onCreatedPlan,
  onStartedRun,
}: SmartRetestModalProps) {
  const [baseRef, setBaseRef] = useState("");
  const [includeUncommitted, setIncludeUncommitted] = useState(true);
  const [preview, setPreview] = useState<SmartRetestPreview | null>(null);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function loadPreview() {
    setLoading(true);
    setError(null);
    try {
      const p = await previewSmartRetest(baseRunId, {
        baseRef: baseRef.trim() || undefined,
        includeUncommitted,
      });
      setPreview(p);
      const nextSel: Record<string, boolean> = {};
      for (const item of p.items) {
        nextSel[item.code] = item.selected;
      }
      setSelected(nextSel);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to preview smart retest."
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadPreview();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseRunId]);

  async function handleCreate(autoStart: boolean) {
    setSubmitting(true);
    setError(null);
    try {
      const chosen = Object.entries(selected)
        .filter(([, checked]) => checked)
        .map(([code]) => code);
      const res = await createSmartRetest(baseRunId, {
        baseRef: baseRef.trim() || undefined,
        includeUncommitted,
        selectedCodes: chosen,
        autoStart,
      });
      if (autoStart && res.started) {
        onStartedRun(res.run.id);
      } else {
        onCreatedPlan(res.run.id);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to create smart retest."
      );
    } finally {
      setSubmitting(false);
    }
  }

  const checkedCount = Object.values(selected).filter(Boolean).length;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-lg border border-[rgba(134,239,172,0.14)] bg-[#0E1812] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[rgba(134,239,172,0.09)] px-4 py-3">
          <div className="flex items-center gap-2">
            <Zap className="h-4 w-4 text-amber-400" />
            <h2 className="text-sm font-semibold text-white">
              Git-Diff Smart Retest
            </h2>
            <span className="font-mono text-[10px] text-[#93AB9D]">
              base: {baseRunId}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-[#93AB9D] hover:bg-[#171c26] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Controls */}
        <div className="flex flex-wrap items-center gap-3 border-b border-[rgba(134,239,172,0.09)] bg-[#080E0B] px-4 py-2.5">
          <input
            type="text"
            value={baseRef}
            onChange={(e) => setBaseRef(e.target.value)}
            placeholder="Base Git ref (optional, e.g. HEAD~1)"
            className="min-w-[210px] rounded border border-[rgba(134,239,172,0.14)] bg-[#0E1812] px-2.5 py-1 font-mono text-[11px] text-white"
          />
          <label className="flex items-center gap-1.5 text-[11px] text-[#E7F2EB]">
            <input
              type="checkbox"
              checked={includeUncommitted}
              onChange={(e) => setIncludeUncommitted(e.target.checked)}
              className="accent-emerald-500"
            />
            Include uncommitted changes
          </label>
          <button
            type="button"
            onClick={() => void loadPreview()}
            disabled={loading}
            className="inline-flex items-center gap-1 rounded border border-[rgba(134,239,172,0.18)] bg-[#14231B] px-2.5 py-1 text-[11px] text-[#E7F2EB] hover:border-emerald-500/50"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
            Refresh Diff
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          {error && (
            <div className="rounded border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              {error}
            </div>
          )}

          {loading && !preview && (
            <div className="p-4 font-mono text-xs text-[#93AB9D]">
              Scanning Git diff & mapping impacted test cases...
            </div>
          )}

          {preview && (
            <>
              {preview.warning && (
                <div className="rounded border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                  {preview.warning}
                </div>
              )}

              {/* Stats Row */}
              <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-emerald-300">
                  Est. Savings: {preview.estimatedSavingsPct}%
                </span>
                <span className="rounded border border-[rgba(134,239,172,0.14)] bg-[#0E1812] px-2 py-0.5 text-[#E7F2EB]">
                  Selected: {checkedCount}/{preview.items.length}
                </span>
                <span className="rounded border border-[rgba(134,239,172,0.14)] bg-[#0E1812] px-2 py-0.5 text-[#93AB9D]">
                  Base ref: {preview.baseRefUsed}
                </span>
                {preview.branch && (
                  <span className="rounded border border-[rgba(134,239,172,0.14)] bg-[#0E1812] px-2 py-0.5 text-[#93AB9D]">
                    {preview.branch} @ {preview.currentCommit?.slice(0, 7) ?? "—"}
                  </span>
                )}
              </div>

              {/* Changed Files */}
              {preview.changedFiles.length > 0 && (
                <div>
                  <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#5A7365]">
                    Changed Files ({preview.changedFiles.length})
                  </div>
                  <div className="max-h-24 overflow-y-auto rounded border border-[rgba(134,239,172,0.09)] bg-[#080E0B] p-2 font-mono text-[10px] text-[#93AB9D]">
                    {preview.changedFiles.map((f) => (
                      <div key={f.path} className="flex gap-2">
                        <span className="w-16 shrink-0 uppercase text-amber-300">
                          {f.status}
                        </span>
                        <span className="truncate">{f.path}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Impacted Routes & Tables Chips */}
              {(preview.impactedRoutes.length > 0 ||
                preview.impactedTables.length > 0) && (
                <div className="flex flex-wrap gap-1.5">
                  {preview.impactedRoutes.map((r) => (
                    <span
                      key={`route-${r}`}
                      className="rounded border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 font-mono text-[10px] text-sky-300"
                    >
                      route: {r}
                    </span>
                  ))}
                  {preview.impactedTables.map((t) => (
                    <span
                      key={`tbl-${t}`}
                      className="rounded border border-violet-500/30 bg-violet-500/10 px-2 py-0.5 font-mono text-[10px] text-violet-300"
                    >
                      table: {t}
                    </span>
                  ))}
                </div>
              )}

              {/* Test Case Checklist */}
              <div>
                <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#5A7365]">
                  Test Case Selection
                </div>
                <div className="divide-y divide-[rgba(134,239,172,0.06)] rounded border border-[rgba(134,239,172,0.09)] bg-[#080E0B]">
                  {preview.items.map((item) => (
                    <label
                      key={item.code}
                      className="flex cursor-pointer items-start gap-2.5 px-3 py-2 text-xs hover:bg-[#14231B]"
                    >
                      <input
                        type="checkbox"
                        checked={Boolean(selected[item.code])}
                        onChange={(e) =>
                          setSelected((prev) => ({
                            ...prev,
                            [item.code]: e.target.checked,
                          }))
                        }
                        className="mt-0.5 accent-emerald-500"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono font-semibold text-emerald-300">
                            {item.code}
                          </span>
                          <span className="font-medium text-white">
                            {item.title}
                          </span>
                          {item.isPrerequisite && (
                            <span className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[9px] uppercase text-amber-300">
                              prereq
                            </span>
                          )}
                          <span className="rounded border border-[rgba(134,239,172,0.14)] bg-[#0E1812] px-1.5 py-0.5 font-mono text-[9px] uppercase text-[#93AB9D]">
                            prev: {item.previousStatus}
                          </span>
                        </div>
                        {item.reasons.length > 0 && (
                          <div className="mt-0.5 text-[10px] text-[#93AB9D]">
                            {item.reasons.join(" · ")}
                          </div>
                        )}
                      </div>
                    </label>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-[rgba(134,239,172,0.09)] bg-[#080E0B] px-4 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-[rgba(134,239,172,0.14)] px-3 py-1.5 text-xs text-[#93AB9D] hover:text-white"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={submitting || checkedCount === 0}
            onClick={() => void handleCreate(false)}
            className="rounded border border-[rgba(134,239,172,0.18)] bg-[#14231B] px-3 py-1.5 text-xs font-medium text-[#E7F2EB] hover:border-emerald-500/50 disabled:opacity-50"
          >
            Create Plan Only
          </button>
          <button
            type="button"
            disabled={submitting || checkedCount === 0}
            onClick={() => void handleCreate(true)}
            className="inline-flex items-center gap-1.5 rounded bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            Create &amp; Run Now
          </button>
        </div>
      </div>
    </div>
  );
}
