import { useEffect, useState } from "react";
import { Copy, Download, FolderGit2, X, Wrench } from "lucide-react";
import type {
  FixHandoffPack,
  HandoffFormat,
  HandoffTargetAgent,
} from "@torve-qa/shared";
import { fetchFixHandoff, saveFixHandoff } from "../../lib/core";
import { useToast } from "../common/ToastProvider";

interface FixHandoffModalProps {
  runId: string;
  repoPath?: string | null;
  onClose: () => void;
}

const TARGET_AGENTS: Array<{ key: HandoffTargetAgent; label: string }> = [
  { key: "claude_code", label: "Claude Code" },
  { key: "codex", label: "Codex" },
  { key: "antigravity", label: "Antigravity" },
  { key: "opencode", label: "OpenCode" },
  { key: "generic", label: "Generic" },
];

export function FixHandoffModal({
  runId,
  repoPath,
  onClose,
}: FixHandoffModalProps) {
  const { pushToast } = useToast();
  const [targetAgent, setTargetAgent] =
    useState<HandoffTargetAgent>("claude_code");
  const [format, setFormat] = useState<HandoffFormat>("prompt");
  const [priorities, setPriorities] = useState<Array<"P0" | "P1" | "P2">>([
    "P0",
    "P1",
    "P2",
  ]);
  const [pack, setPack] = useState<FixHandoffPack | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    setError(null);
    void fetchFixHandoff(runId, { format, targetAgent, priorities })
      .then((res) => setPack(res))
      .catch((err) =>
        setError(
          err instanceof Error ? err.message : "Failed to build fix handoff."
        )
      )
      .finally(() => setLoading(false));
  }, [runId, format, targetAgent, priorities]);

  function togglePriority(p: "P0" | "P1" | "P2") {
    setPriorities((prev) => {
      if (prev.includes(p)) {
        const next = prev.filter((item) => item !== p);
        return next.length > 0 ? next : [p];
      }
      return [...prev, p].sort();
    });
  }

  const previewText = pack
    ? format === "json"
      ? JSON.stringify(pack, null, 2)
      : pack.markdownPrompt
    : "";

  async function handleCopy() {
    if (!previewText) return;
    try {
      await navigator.clipboard.writeText(previewText);
      pushToast("Fix handoff copied to clipboard (secrets redacted).", "success");
    } catch {
      pushToast("Clipboard write failed. Use Download File instead.", "error");
    }
  }

  function handleDownload() {
    if (!previewText || !pack) return;
    const ext = format === "json" ? "json" : "md";
    const mime =
      format === "json"
        ? "application/json;charset=utf-8"
        : "text/markdown;charset=utf-8";
    const blob = new Blob([previewText], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `torve-qa-fix-handoff-${pack.runId.slice(0, 12)}.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
    pushToast(`Downloaded ${a.download}`, "success");
  }

  async function handleSaveToRepo() {
    try {
      const saved = await saveFixHandoff(runId, {
        format,
        targetAgent,
        priorities,
        destination: "repo",
      });
      pushToast(`Saved to repo: ${saved.filePath}`, "success");
    } catch (err) {
      pushToast(
        err instanceof Error ? err.message : "Failed to save handoff file.",
        "error"
      );
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
      <div className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-lg border border-[rgba(134,239,172,0.14)] bg-[#0E1812] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[rgba(134,239,172,0.09)] px-4 py-3">
          <div className="flex items-center gap-2">
            <Wrench className="h-4 w-4 text-emerald-400" />
            <h2 className="text-sm font-semibold text-white">
              One-Click Coding Agent Fix Handoff
            </h2>
            {pack && (
              <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                {pack.tasks.length} task(s) · ~{pack.estimatedTokens} tokens
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-[#93AB9D] hover:bg-[#171c26] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Options Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[rgba(134,239,172,0.09)] bg-[#080E0B] px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {TARGET_AGENTS.map((a) => (
              <button
                key={a.key}
                type="button"
                onClick={() => setTargetAgent(a.key)}
                className={`rounded border px-2.5 py-1 text-[11px] font-medium transition ${
                  targetAgent === a.key
                    ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-200"
                    : "border-[rgba(134,239,172,0.14)] bg-[#0E1812] text-[#93AB9D] hover:text-white"
                }`}
              >
                {a.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1">
              {(["P0", "P1", "P2"] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => togglePriority(p)}
                  className={`rounded border px-2 py-0.5 font-mono text-[10px] font-bold ${
                    priorities.includes(p)
                      ? "border-amber-500/50 bg-amber-500/15 text-amber-200"
                      : "border-[rgba(134,239,172,0.14)] bg-[#0E1812] text-[#5A7365]"
                  }`}
                >
                  {p}
                </button>
              ))}
            </div>

            <select
              value={format}
              onChange={(e) => setFormat(e.target.value as HandoffFormat)}
              className="rounded border border-[rgba(134,239,172,0.14)] bg-[#0E1812] px-2 py-1 font-mono text-[10px] text-[#E7F2EB]"
            >
              <option value="prompt">Agent Prompt (.md)</option>
              <option value="json">Structured (.json)</option>
            </select>
          </div>
        </div>

        {/* Preview Body */}
        <div className="flex-1 overflow-y-auto bg-[#050907] p-4">
          {error && (
            <div className="rounded border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              {error}
            </div>
          )}
          {loading && !pack ? (
            <div className="font-mono text-xs text-[#93AB9D]">
              Redacting evidence & building fix handoff pack...
            </div>
          ) : (
            <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-[#E7F2EB]">
              {previewText}
            </pre>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[rgba(134,239,172,0.09)] bg-[#080E0B] px-4 py-3">
          <span className="font-mono text-[10px] text-[#5A7365]">
            All secrets, JWTs &amp; keys are automatically redacted.
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {(repoPath || pack?.repoPath) && (
              <button
                type="button"
                onClick={() => void handleSaveToRepo()}
                className="inline-flex items-center gap-1.5 rounded border border-[rgba(134,239,172,0.18)] bg-[#14231B] px-3 py-1.5 text-xs font-medium text-[#E7F2EB] hover:border-emerald-500/50"
              >
                <FolderGit2 className="h-3.5 w-3.5" />
                Save to Repo
              </button>
            )}
            <button
              type="button"
              onClick={handleDownload}
              disabled={!pack}
              className="inline-flex items-center gap-1.5 rounded border border-[rgba(134,239,172,0.18)] bg-[#14231B] px-3 py-1.5 text-xs font-medium text-[#E7F2EB] hover:border-emerald-500/50 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              Download File
            </button>
            <button
              type="button"
              onClick={() => void handleCopy()}
              disabled={!pack}
              className="inline-flex items-center gap-1.5 rounded bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              <Copy className="h-3.5 w-3.5" />
              Copy to Clipboard
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
