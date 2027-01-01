import { useEffect, useState } from "react";
import { Download, X } from "lucide-react";
import type { TestCaseRecord, TraceSummary } from "@torve-qa/shared";
import { fetchTraceSummary, getEvidenceFileUrl } from "../../lib/core";

interface EvidenceItem {
  id: string;
  run_id: string;
  test_case_id: string | null;
  type: string;
  file_path: string;
  metadata_json: string | null;
  created_at: string;
}

interface EvidenceDrawerProps {
  testCase: TestCaseRecord;
  evidence: EvidenceItem[];
  onClose: () => void;
}

function safeSteps(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

export function EvidenceDrawer({
  testCase,
  evidence,
  onClose,
}: EvidenceDrawerProps) {
  const [jsonPreviews, setJsonPreviews] = useState<Record<string, string>>({});
  const [traceSummaries, setTraceSummaries] = useState<Record<string, TraceSummary>>({});
  const matched = evidence.filter((e) => e.test_case_id === testCase.id);
  const screenshots = matched.filter((e) => e.type === "screenshot");
  const traces = matched.filter((e) => e.type === "playwright_trace");
  const jsonArtifacts = matched.filter(
    (e) => e.type !== "screenshot" && e.type !== "playwright_trace"
  );

  useEffect(() => {
    let active = true;
    for (const art of jsonArtifacts) {
      void fetch(getEvidenceFileUrl(art.id))
        .then((r) => r.text())
        .then((txt) => {
          if (!active) return;
          setJsonPreviews((prev) => ({ ...prev, [art.id]: txt }));
        })
        .catch(() => {});
    }
    for (const tr of traces) {
      void fetchTraceSummary(tr.id)
        .then((summary) => {
          if (!active) return;
          setTraceSummaries((prev) => ({ ...prev, [tr.id]: summary }));
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [testCase.id]);

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/70">
      <div className="flex h-full w-full max-w-2xl flex-col border-l border-[rgba(134,239,172,0.14)] bg-[#0E1812]">
        <div className="flex items-start justify-between border-b border-[rgba(134,239,172,0.09)] px-5 py-4">
          <div>
            <div className="flex items-center gap-2 font-mono text-xs">
              <span className="font-bold text-emerald-300">{testCase.code}</span>
              <span className="uppercase text-[#93AB9D]">{testCase.status}</span>
              {testCase.is_flaky === 1 && (
                <span className="rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 text-[9px] text-sky-300">
                  FLAKY
                </span>
              )}
              {testCase.verified_fail === 1 && (
                <span className="rounded border border-rose-500/40 bg-rose-500/15 px-1.5 py-0.5 text-[9px] text-rose-300">
                  VERIFIED FAIL
                </span>
              )}
            </div>
            <h2 className="mt-1 text-sm font-semibold text-white">
              {testCase.title}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-[#5e687c] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-5 text-xs">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="rounded border border-[#191f2a] bg-[#080E0B] p-3">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[#5A7365]">
                Expected
              </div>
              <p className="mt-1 text-[#E7F2EB]">{testCase.expected}</p>
            </div>
            <div className="rounded border border-[#191f2a] bg-[#080E0B] p-3">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[#5A7365]">
                Actual
              </div>
              <p className="mt-1 text-[#E7F2EB]">
                {testCase.actual ?? "(no result recorded)"}
              </p>
            </div>
          </div>

          <div>
            <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#5A7365]">
              Steps
            </div>
            <ol className="list-decimal space-y-1 pl-5 text-[#E7F2EB]">
              {safeSteps(testCase.steps_json).map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ol>
          </div>

          {screenshots.length > 0 && (
            <div className="space-y-2">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[#5A7365]">
                Screenshots ({screenshots.length})
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {screenshots.map((s) => (
                  <a
                    key={s.id}
                    href={getEvidenceFileUrl(s.id)}
                    target="_blank"
                    rel="noreferrer"
                    className="overflow-hidden rounded border border-[rgba(134,239,172,0.12)] bg-[#080E0B] transition hover:border-emerald-500/50"
                  >
                    <img
                      src={getEvidenceFileUrl(s.id)}
                      alt={s.id}
                      className="w-full object-contain"
                    />
                    <div className="px-2 py-1 font-mono text-[10px] text-[#93AB9D]">
                      {s.id}
                    </div>
                  </a>
                ))}
              </div>
            </div>
          )}

          {traces.length > 0 && (
            <div className="space-y-2">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[#5A7365]">
                Native Trace Waterfall ({traces.length})
              </div>
              {traces.map((tr) => {
                const sum = traceSummaries[tr.id];
                return (
                  <div
                    key={tr.id}
                    className="space-y-2 rounded border border-[rgba(134,239,172,0.12)] bg-[#080E0B] p-3"
                  >
                    <div className="flex items-center justify-between font-mono text-[10px]">
                      <span className="text-emerald-300">
                        {tr.id} {sum ? `· ${sum.actions.length} actions · ${sum.networkWaterfall.length} reqs · ${(sum.zipSizeBytes / 1024).toFixed(0)} KB` : ""}
                      </span>
                      <a
                        href={getEvidenceFileUrl(tr.id)}
                        download
                        className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-emerald-300 hover:bg-emerald-500/20"
                      >
                        <Download className="h-3 w-3" /> .zip Trace
                      </a>
                    </div>
                    {sum && sum.networkWaterfall.length > 0 && (
                      <div className="max-h-40 overflow-y-auto border-t border-[#191f2a] pt-2 font-mono text-[10px]">
                        {sum.networkWaterfall.slice(0, 20).map((n, i) => (
                          <div key={i} className="flex items-center gap-2 py-0.5">
                            <span className="w-10 text-[#5A7365]">{n.method}</span>
                            <span
                              className={`w-8 ${
                                n.status >= 400 ? "text-rose-300" : "text-emerald-300"
                              }`}
                            >
                              {n.status}
                            </span>
                            <span className="flex-1 truncate text-[#E7F2EB]">{n.url}</span>
                            <span className="text-[#5A7365]">{n.durationMs}ms</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {jsonArtifacts.length > 0 && (
            <div className="space-y-2">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[#5A7365]">
                Proof Packets ({jsonArtifacts.length})
              </div>
              {jsonArtifacts.map((art) => (
                <div
                  key={art.id}
                  className="overflow-hidden rounded border border-[rgba(134,239,172,0.12)] bg-[#080E0B]"
                >
                  <div className="border-b border-[#191f2a] px-3 py-1.5 font-mono text-[10px] text-emerald-300">
                    {art.type} · {art.id}
                  </div>
                  <pre className="max-h-72 overflow-auto p-3 font-mono text-[10px] leading-relaxed text-[#b6c0d1]">
                    {jsonPreviews[art.id] ?? "Loading artifact..."}
                  </pre>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
