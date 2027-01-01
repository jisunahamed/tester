import { useEffect, useMemo, useState } from "react";
import { Command, CornerDownLeft, Search } from "lucide-react";
import type { RunRecord } from "@torve-qa/shared";

export interface PaletteAction {
  id: string;
  label: string;
  group: string;
  hint?: string;
  onSelect: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  runs: RunRecord[];
  baseActions: PaletteAction[];
  onSelectRun: (runId: string) => void;
}

export function CommandPalette({
  open,
  onClose,
  runs,
  baseActions,
  onSelectRun,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);

  const actions = useMemo<PaletteAction[]>(() => {
    const runActions: PaletteAction[] = runs.slice(0, 8).map((r) => ({
      id: `run-${r.id}`,
      label: r.project_name,
      group: "Recent Audits",
      hint: `${r.score ?? "--"}/100 · ${r.id.slice(0, 12)}`,
      onSelect: () => onSelectRun(r.id),
    }));
    const all = [...baseActions, ...runActions];
    const q = query.trim().toLowerCase();
    if (!q) return all;
    return all.filter(
      (a) =>
        a.label.toLowerCase().includes(q) ||
        a.group.toLowerCase().includes(q) ||
        (a.hint?.toLowerCase().includes(q) ?? false)
    );
  }, [baseActions, runs, query, onSelectRun]);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIdx(0);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIdx((i) => Math.min(i + 1, Math.max(0, actions.length - 1)));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIdx((i) => Math.max(0, i - 1));
      } else if (e.key === "Enter" && actions[activeIdx]) {
        e.preventDefault();
        actions[activeIdx].onSelect();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, actions, activeIdx, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[90] flex items-start justify-center bg-black/65 p-4 pt-24 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="animate-fade-in w-full max-w-xl overflow-hidden rounded-2xl border border-[rgba(134,239,172,0.14)] bg-[#0A120D]/95 shadow-2xl backdrop-blur-md"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 border-b border-[rgba(134,239,172,0.08)] px-4 py-3">
          <Search className="h-4 w-4 text-[#5A7365]" />
          <input
            autoFocus
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIdx(0);
            }}
            placeholder="Jump to a screen, action, or recent audit..."
            className="flex-1 bg-transparent text-xs text-[#E7F2EB] placeholder-[#5A7365] focus:outline-none"
          />
          <kbd className="rounded-md border border-[rgba(134,239,172,0.14)] bg-[#0E1812] px-1.5 py-0.5 font-mono text-[10px] text-[#93AB9D]">
            ESC
          </kbd>
        </div>

        <div className="max-h-80 overflow-y-auto p-1.5">
          {actions.length === 0 ? (
            <div className="px-3 py-8 text-center text-xs text-[#5A7365]">
              No matching commands or audits.
            </div>
          ) : (
            actions.map((action, idx) => {
              const active = idx === activeIdx;
              return (
                <button
                  key={action.id}
                  type="button"
                  onClick={() => {
                    action.onSelect();
                    onClose();
                  }}
                  onMouseEnter={() => setActiveIdx(idx)}
                  className={`flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-xs transition ${
                    active
                      ? "bg-[#14231B] text-[#E7F2EB]"
                      : "text-[#93AB9D] hover:bg-[#0E1812]"
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Command
                      className={`h-3.5 w-3.5 shrink-0 ${
                        active ? "text-[#34D399]" : "text-[#5A7365]"
                      }`}
                    />
                    <span className="truncate font-medium">{action.label}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="font-mono text-[10px] text-[#5A7365]">
                      {action.hint ?? action.group}
                    </span>
                    {active && (
                      <CornerDownLeft className="h-3 w-3 text-[#34D399]" />
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
