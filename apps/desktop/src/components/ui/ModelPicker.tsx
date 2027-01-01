import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Eye, Search } from "lucide-react";
import type { TorveModelInfo } from "@torve-qa/shared";

interface ModelPickerProps {
  value: string;
  onChange: (modelId: string) => void;
  models: TorveModelInfo[];
  disabled?: boolean;
  placeholder?: string;
}

export function ModelPicker({
  value,
  onChange,
  models,
  disabled = false,
  placeholder = "Search or pick a model...",
}: ModelPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const containerRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  useEffect(() => {
    if (open) {
      setQuery("");
      window.setTimeout(() => searchInputRef.current?.focus(), 10);
    }
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matches = q
      ? models.filter(
          (m) =>
            m.id.toLowerCase().includes(q) ||
            m.name.toLowerCase().includes(q) ||
            (m.provider?.toLowerCase().includes(q) ?? false)
        )
      : models;
    return matches.slice(0, 80);
  }, [models, query]);

  const trimmedQuery = query.trim();
  const exactExists =
    trimmedQuery.length > 0 &&
    models.some((m) => m.id.toLowerCase() === trimmedQuery.toLowerCase());

  return (
    <div ref={containerRef} className="relative w-full min-w-[210px]">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-between gap-2 rounded-lg border border-[rgba(134,239,172,0.14)] bg-[#080E0B] px-2.5 py-1.5 text-left font-mono text-[11px] text-[#E7F2EB] transition hover:border-[rgba(74,222,128,0.3)] focus:border-[#34D399]/60 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
      >
        <span className={`truncate ${value ? "text-[#E7F2EB]" : "text-[#5A7365]"}`}>
          {value || placeholder}
        </span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#5A7365]" />
      </button>

      {open && (
        <div className="animate-fade-in absolute left-0 right-0 top-[calc(100%+4px)] z-50 overflow-hidden rounded-xl border border-[rgba(134,239,172,0.18)] bg-[#0A130E] shadow-2xl">
          <div className="flex items-center gap-2 border-b border-[rgba(134,239,172,0.08)] bg-[#080E0B] px-2.5 py-2">
            <Search className="h-3.5 w-3.5 shrink-0 text-[#5A7365]" />
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`Search ${models.length} models...`}
              className="w-full bg-transparent font-mono text-[11px] text-[#E7F2EB] placeholder-[#5A7365] focus:outline-none"
            />
          </div>

          <div className="max-h-60 overflow-y-auto p-1">
            {filtered.map((m) => {
              const selected = m.id === value;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => {
                    onChange(m.id);
                    setOpen(false);
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${
                    selected
                      ? "bg-[#14231B] text-[#34D399]"
                      : "text-[#E7F2EB] hover:bg-[#0E1812]"
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-mono text-[11px] font-medium">
                      {m.id}
                    </div>
                    {m.name !== m.id && (
                      <div className="truncate text-[10px] text-[#5A7365]">
                        {m.name}
                      </div>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {m.supportsVision && (
                      <span
                        title="Supports vision"
                        className="rounded border border-[#38BDF8]/30 bg-[#38BDF8]/10 px-1 py-0.5 text-[#38BDF8]"
                      >
                        <Eye className="h-2.5 w-2.5" />
                      </span>
                    )}
                    {m.contextLength && (
                      <span className="font-mono text-[9px] text-[#5A7365]">
                        {Math.round(m.contextLength / 1000)}k
                      </span>
                    )}
                    {selected && <Check className="h-3.5 w-3.5 text-[#34D399]" />}
                  </div>
                </button>
              );
            })}

            {trimmedQuery && !exactExists && (
              <button
                type="button"
                onClick={() => {
                  onChange(trimmedQuery);
                  setOpen(false);
                }}
                className="mt-1 flex w-full items-center justify-between rounded-lg border border-dashed border-[rgba(134,239,172,0.2)] px-2.5 py-1.5 text-left font-mono text-[11px] text-[#93AB9D] hover:bg-[#14231B] hover:text-[#E7F2EB]"
              >
                <span className="truncate">Use custom: {trimmedQuery}</span>
              </button>
            )}

            {filtered.length === 0 && !trimmedQuery && (
              <div className="px-3 py-4 text-center text-[11px] text-[#5A7365]">
                No models loaded yet. Click Refresh Models.
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
