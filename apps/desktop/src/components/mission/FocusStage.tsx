import { useEffect, useRef, useState } from "react";
import { AlertOctagon, ArrowLeft, ListChecks } from "lucide-react";
import type { BrowserSessionInfo } from "@torve-qa/shared";
import {
  missionStore,
  type ActivityEntry,
  type SessionErrorEntry,
} from "../../lib/mission-store";
import { Badge, Button } from "../ui";
import { BrowserTile } from "./BrowserTile";

interface FocusStageProps {
  session: BrowserSessionInfo;
  allSessions: BrowserSessionInfo[];
  actions: ActivityEntry[];
  errors: SessionErrorEntry[];
  onBackToGrid: () => void;
  onSelectSession: (sessionId: string) => void;
}

export function FocusStage({
  session,
  allSessions,
  actions,
  errors,
  onBackToGrid,
  onSelectSession,
}: FocusStageProps) {
  const [tab, setTab] = useState<"actions" | "errors">("actions");
  const imgRef = useRef<HTMLImageElement | null>(null);
  const placeholderRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    return missionStore.subscribeFrame(session.sessionId, (frame) => {
      if (imgRef.current) {
        imgRef.current.src = frame.dataUrl;
        imgRef.current.style.opacity = "1";
      }
      if (placeholderRef.current) {
        placeholderRef.current.style.display = "none";
      }
    });
  }, [session.sessionId]);

  const others = allSessions.filter((s) => s.sessionId !== session.sessionId);

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[rgba(134,239,172,0.1)] bg-[#0E1812] px-3 py-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <Button variant="secondary" size="xs" onClick={onBackToGrid}>
            <ArrowLeft className="h-3.5 w-3.5" /> Back to Grid
          </Button>
          <span
            className="h-2.5 w-2.5 shrink-0 rounded-full"
            style={{
              backgroundColor: session.color,
              boxShadow: `0 0 8px ${session.color}`,
            }}
          />
          <span className="text-xs font-semibold text-[#E7F2EB]">
            {session.agentName}
          </span>
          {session.sessionKind === "os_desktop" && (
            <Badge tone="violet">OS DESKTOP</Badge>
          )}
          {session.sessionKind === "extension" && (
            <Badge tone="emerald">EXT</Badge>
          )}
          <span className="truncate rounded-md bg-[#080E0B] px-2 py-0.5 font-mono text-[11px] text-[#93AB9D]">
            {session.url || "about:blank"}
          </span>
        </div>
        <Badge tone="emerald" dot pulse>
          FOCUS · 1280px HD
        </Badge>
      </div>

      {/* Main Split: Stage / Inspector */}
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-12">
        <div className="flex min-h-0 flex-col gap-3 lg:col-span-8">
          <div className="relative flex-1 overflow-hidden rounded-xl border border-[rgba(134,239,172,0.12)] bg-[#040705]">
            <div
              ref={placeholderRef}
              className="absolute inset-0 flex items-center justify-center font-mono text-xs text-[#5A7365]"
            >
              Upgrading CDP stream to 1280px HD…
            </div>
            <img
              ref={imgRef}
              alt={session.agentName}
              draggable={false}
              className="h-full w-full object-contain opacity-0 transition-opacity duration-150"
            />
          </div>

          {others.length > 0 && (
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
              {others.slice(0, 5).map((s) => (
                <BrowserTile
                  key={s.sessionId}
                  session={s}
                  onFocus={onSelectSession}
                  compact
                />
              ))}
            </div>
          )}
        </div>

        <aside className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-[rgba(134,239,172,0.1)] bg-[#0E1812] lg:col-span-4">
          <div className="flex border-b border-[rgba(134,239,172,0.08)]">
            <button
              type="button"
              onClick={() => setTab("actions")}
              className={`flex flex-1 items-center justify-center gap-1.5 py-2.5 text-[11px] font-medium transition ${
                tab === "actions"
                  ? "border-b-2 border-[#34D399] text-[#E7F2EB]"
                  : "text-[#5A7365] hover:text-[#93AB9D]"
              }`}
            >
              <ListChecks className="h-3.5 w-3.5" />
              Actions ({actions.length})
            </button>
            <button
              type="button"
              onClick={() => setTab("errors")}
              className={`flex flex-1 items-center justify-center gap-1.5 py-2.5 text-[11px] font-medium transition ${
                tab === "errors"
                  ? "border-b-2 border-[#F87171] text-[#E7F2EB]"
                  : "text-[#5A7365] hover:text-[#93AB9D]"
              }`}
            >
              <AlertOctagon className="h-3.5 w-3.5" />
              Console &amp; Net ({errors.length})
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-3 font-mono text-[11px]">
            {tab === "actions" ? (
              actions.length === 0 ? (
                <div className="py-8 text-center text-[#5A7365]">
                  No actions logged for this agent yet.
                </div>
              ) : (
                <ul className="space-y-1.5">
                  {actions.map((a) => (
                    <li
                      key={a.id}
                      className="rounded-lg border border-[rgba(134,239,172,0.08)] bg-[#080E0B] px-2.5 py-2"
                    >
                      <div className="flex items-center justify-between gap-2 text-[9px] text-[#5A7365]">
                        <span style={{ color: a.color ?? "#34D399" }}>{a.kind}</span>
                        <span>{new Date(a.timestamp).toLocaleTimeString()}</span>
                      </div>
                      <div className="mt-1 text-[#E7F2EB]">{a.title}</div>
                      {a.detail && (
                        <div className="mt-0.5 text-[10px] text-[#5A7365]">
                          {a.detail}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )
            ) : errors.length === 0 ? (
              <div className="py-8 text-center text-[#5A7365]">
                No console or network errors captured.
              </div>
            ) : (
              <ul className="space-y-1.5">
                {errors.map((err, i) => (
                  <li
                    key={`${err.timestamp}-${i}`}
                    className="rounded-lg border border-[#F87171]/25 bg-[#F87171]/10 px-2.5 py-2 text-[#FECACA]"
                  >
                    <div className="flex items-center justify-between gap-2 text-[9px] uppercase text-[#F87171]">
                      <span>{err.kind}</span>
                      <span>{new Date(err.timestamp).toLocaleTimeString()}</span>
                    </div>
                    <div className="mt-1 break-words">{err.message}</div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
