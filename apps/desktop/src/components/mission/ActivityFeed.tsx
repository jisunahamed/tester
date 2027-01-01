import { useMemo, useState } from "react";
import { Trash2, X } from "lucide-react";
import type { BrowserSessionInfo } from "@torve-qa/shared";
import type { ActivityEntry } from "../../lib/mission-store";
import { Select } from "../ui";

interface ActivityFeedProps {
  entries: ActivityEntry[];
  sessions: BrowserSessionInfo[];
  onClear: () => void;
  onClose: () => void;
}

export function ActivityFeed({
  entries,
  sessions,
  onClear,
  onClose,
}: ActivityFeedProps) {
  const [filter, setFilter] = useState<string>("all");

  const filtered = useMemo(() => {
    if (filter === "all") return entries;
    if (filter === "errors") return entries.filter((e) => e.kind === "error");
    return entries.filter((e) => e.agentId === filter);
  }, [entries, filter]);

  return (
    <aside className="animate-slide-in-right flex h-full w-72 shrink-0 flex-col overflow-hidden rounded-xl border border-[rgba(134,239,172,0.1)] bg-[#0E1812]">
      <div className="flex items-center justify-between border-b border-[rgba(134,239,172,0.08)] px-3 py-2.5">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-[#E7F2EB]">
          Activity Feed
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onClear}
            className="rounded p-1 text-[#5A7365] transition hover:bg-[#14231B] hover:text-[#E7F2EB]"
            title="Clear feed"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-[#5A7365] transition hover:bg-[#14231B] hover:text-[#E7F2EB]"
            title="Hide feed"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="border-b border-[rgba(134,239,172,0.08)] p-2">
        <Select
          mono
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          className="w-full py-1 text-[10px]"
        >
          <option value="all">All Events ({entries.length})</option>
          <option value="errors">Errors Only</option>
          {sessions.map((s) => (
            <option key={s.sessionId} value={s.agentId}>
              {s.agentName}
            </option>
          ))}
        </Select>
      </div>

      <div className="flex-1 overflow-y-auto p-2 font-mono text-[10px]">
        {filtered.length === 0 ? (
          <div className="py-10 text-center text-[#5A7365]">
            No activity yet.
          </div>
        ) : (
          <ul className="space-y-1.5">
            {filtered.map((item) => (
              <li
                key={item.id}
                className={`rounded-lg border px-2.5 py-2 ${
                  item.kind === "error"
                    ? "border-[#F87171]/25 bg-[#F87171]/10"
                    : "border-[rgba(134,239,172,0.06)] bg-[#080E0B]"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="truncate font-semibold"
                    style={{
                      color:
                        item.kind === "error"
                          ? "#FCA5A5"
                          : item.color ?? "#93AB9D",
                    }}
                  >
                    {item.agentName ?? item.kind}
                  </span>
                  <span className="shrink-0 text-[9px] text-[#5A7365]">
                    {new Date(item.timestamp).toLocaleTimeString()}
                  </span>
                </div>
                <div className="mt-1 break-words text-[#E7F2EB]/90">
                  {item.title}
                </div>
                {item.detail && (
                  <div className="mt-0.5 break-words text-[9px] text-[#5A7365]">
                    {item.detail}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}
