import { memo, useEffect, useRef } from "react";
import { Maximize2 } from "lucide-react";
import type { BrowserSessionInfo } from "@torve-qa/shared";
import { missionStore } from "../../lib/mission-store";

interface BrowserTileProps {
  session: BrowserSessionInfo;
  onFocus: (sessionId: string) => void;
  compact?: boolean;
}

export const BrowserTile = memo(function BrowserTile({
  session,
  onFocus,
  compact = false,
}: BrowserTileProps) {
  const imgRef = useRef<HTMLImageElement | null>(null);
  const placeholderRef = useRef<HTMLDivElement | null>(null);
  const cursorRef = useRef<HTMLDivElement | null>(null);
  const cursorLabelRef = useRef<HTMLSpanElement | null>(null);
  const rippleRef = useRef<HTMLDivElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);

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

  useEffect(() => {
    let glowTimer: number | undefined;
    const unsub = missionStore.subscribeCursor(session.sessionId, (cursor) => {
      if (!cursorRef.current) return;
      const vw = session.viewport.width || 1280;
      const vh = session.viewport.height || 800;
      const leftPct = Math.max(0, Math.min(98, (cursor.x / vw) * 100));
      const topPct = Math.max(0, Math.min(98, (cursor.y / vh) * 100));
      cursorRef.current.style.left = `${leftPct}%`;
      cursorRef.current.style.top = `${topPct}%`;
      cursorRef.current.style.opacity = "1";

      if (cursorLabelRef.current) {
        cursorLabelRef.current.textContent = cursor.label ?? cursor.action;
      }

      if (cardRef.current) {
        cardRef.current.style.borderColor = `${session.color}66`;
        if (glowTimer) window.clearTimeout(glowTimer);
        glowTimer = window.setTimeout(() => {
          if (cardRef.current) {
            cardRef.current.style.borderColor = "rgba(134, 239, 172, 0.12)";
          }
        }, 650);
      }

      if (cursor.action === "click" && rippleRef.current) {
        rippleRef.current.animate(
          [
            { transform: "scale(0.3)", opacity: 0.9 },
            { transform: "scale(1.8)", opacity: 0 },
          ],
          { duration: 360, easing: "ease-out" }
        );
      }
    });
    return () => {
      if (glowTimer) window.clearTimeout(glowTimer);
      unsub();
    };
  }, [session.sessionId, session.viewport.width, session.viewport.height, session.color]);

  const truncatedUrl =
    session.url && session.url.length > 34
      ? `…${session.url.slice(-33)}`
      : session.url || "about:blank";

  return (
    <div
      ref={cardRef}
      onClick={() => onFocus(session.sessionId)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onFocus(session.sessionId);
        }
      }}
      className="group flex cursor-pointer flex-col overflow-hidden rounded-xl border border-[rgba(134,239,172,0.12)] bg-[#09100C] transition-colors duration-200 hover:border-[rgba(74,222,128,0.35)]"
    >
      {/* Minimal 30px Top Bar */}
      <div className="flex h-[30px] shrink-0 items-center justify-between gap-2 border-b border-[rgba(134,239,172,0.08)] bg-[#09100C] px-2.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className="h-2 w-2 shrink-0 rounded-full animate-pulse-dot"
            style={{
              backgroundColor: session.color,
              boxShadow: `0 0 8px ${session.color}`,
            }}
          />
          <span className="truncate text-[11px] font-semibold text-[#E7F2EB]">
            {session.agentName}
          </span>
          {session.sessionKind === "os_desktop" && (
            <span className="shrink-0 rounded-full border border-[#A78BFA]/35 bg-[#A78BFA]/12 px-1.5 py-0.5 font-mono text-[8px] font-bold text-[#C4B5FD]">
              OS DESKTOP
            </span>
          )}
          {session.sessionKind === "extension" && (
            <span className="shrink-0 rounded-full border border-[#22C55E]/35 bg-[#22C55E]/12 px-1.5 py-0.5 font-mono text-[8px] font-bold text-[#34D399]">
              EXT
            </span>
          )}
          {!compact && (
            <span className="hidden truncate font-mono text-[10px] text-[#5A7365] xl:inline">
              {truncatedUrl}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {!compact && session.consoleErrorCount > 0 && (
            <span className="rounded-full bg-[#F87171]/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-[#F87171] ring-1 ring-[#F87171]/35">
              C:{session.consoleErrorCount}
            </span>
          )}
          {!compact && session.networkErrorCount > 0 && (
            <span className="rounded-full bg-[#F87171]/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-[#F87171] ring-1 ring-[#F87171]/35">
              N:{session.networkErrorCount}
            </span>
          )}
          <Maximize2 className="h-3 w-3 text-[#5A7365] transition group-hover:text-[#34D399]" />
        </div>
      </div>

      {/* Viewport Stage */}
      <div className="relative aspect-[16/10] w-full overflow-hidden bg-[#040705]">
        <div
          ref={placeholderRef}
          className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 font-mono text-[10px] text-[#5A7365]"
        >
          <span
            className="h-2 w-2 animate-pulse rounded-full"
            style={{ backgroundColor: session.color }}
          />
          <span>Connecting stream…</span>
        </div>

        <img
          ref={imgRef}
          alt={session.agentName}
          draggable={false}
          className="h-full w-full object-contain opacity-0 transition-opacity duration-150"
        />

        {/* 60fps Imperative Cursor HUD Overlay */}
        <div
          ref={cursorRef}
          className="pointer-events-none absolute opacity-0"
          style={{
            left: "5%",
            top: "5%",
            transition: "left 110ms linear, top 110ms linear",
          }}
        >
          <div
            ref={rippleRef}
            className="absolute -left-2.5 -top-2.5 h-6 w-6 rounded-full opacity-0"
            style={{ border: `2px solid ${session.color}` }}
          />
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            style={{ filter: "drop-shadow(0 1px 3px rgba(0,0,0,0.85))" }}
          >
            <path
              d="M3 2L20 11L12.5 13.5L9.5 21L3 2Z"
              fill={session.color}
              stroke="#050907"
              strokeWidth="1.8"
              strokeLinejoin="round"
            />
          </svg>
          {!compact && (
            <div
              className="ml-2.5 mt-[-4px] inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-[#09100C]/90 px-1.5 py-0.5 font-mono text-[9px] font-medium text-[#E7F2EB] shadow-lg backdrop-blur-sm"
              style={{ border: `1px solid ${session.color}` }}
            >
              <span ref={cursorLabelRef} className="max-w-[96px] truncate" />
            </div>
          )}
        </div>

        {/* Subtle Translucent Status Strip */}
        {!compact && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between gap-2 bg-gradient-to-t from-[#050907]/90 via-[#050907]/60 to-transparent px-2.5 pb-1.5 pt-4 font-mono text-[10px]">
            <span className="truncate text-[#93AB9D]">
              {session.statusText || "idle"}
            </span>
            <span
              className="shrink-0 text-[9px] font-semibold uppercase"
              style={{ color: session.color }}
            >
              {session.mode === "focus" ? "HD" : "LIVE"}
            </span>
          </div>
        )}
      </div>
    </div>
  );
});
