import { useEffect, useMemo, useState } from "react";
import { Pause, Play, SkipBack, SkipForward } from "lucide-react";
import type { ReplayTimeline } from "@torve-qa/shared";
import { getEvidenceFileUrl } from "../../lib/core";

interface ReplayPlayerProps {
  timeline: ReplayTimeline;
}

function formatMs(ms: number): string {
  const sec = ms / 1000;
  const mins = Math.floor(sec / 60);
  const rem = (sec % 60).toFixed(1).padStart(4, "0");
  return `${String(mins).padStart(2, "0")}:${rem}`;
}

export function ReplayPlayer({ timeline }: ReplayPlayerProps) {
  const [agentFilter, setAgentFilter] = useState("all");
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [index, setIndex] = useState(0);

  const frames = useMemo(() => {
    if (agentFilter === "all") return timeline.frames;
    return timeline.frames.filter((f) => f.agentId === agentFilter);
  }, [timeline.frames, agentFilter]);

  useEffect(() => {
    setIndex(0);
    setPlaying(false);
  }, [agentFilter, timeline.runId]);

  useEffect(() => {
    if (!playing || frames.length <= 1) return;
    const timer = window.setInterval(() => {
      setIndex((prev) => {
        if (prev + 1 >= frames.length) {
          setPlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, Math.max(150, Math.round(900 / speed)));
    return () => window.clearInterval(timer);
  }, [playing, speed, frames.length]);

  const current = frames[index];

  if (frames.length === 0) {
    return (
      <div className="rounded-xl border border-[rgba(134,239,172,0.09)] bg-[#0E1812] p-8 text-center text-xs text-[#5A7365]">
        No replay frames recorded for this run yet.
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* Controls Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[rgba(134,239,172,0.09)] bg-[#0E1812] px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setAgentFilter("all")}
            className={`rounded px-2.5 py-1 font-mono text-[10px] ${
              agentFilter === "all"
                ? "bg-[#14231B] text-white"
                : "text-[#93AB9D] hover:text-white"
            }`}
          >
            All Agents ({timeline.frames.length})
          </button>
          {timeline.agents.map((a) => (
            <button
              key={a.agentId}
              type="button"
              onClick={() => setAgentFilter(a.agentId)}
              className={`inline-flex items-center gap-1.5 rounded border px-2 py-1 font-mono text-[10px] ${
                agentFilter === a.agentId
                  ? "border-emerald-500/50 bg-[#14231B] text-white"
                  : "border-[rgba(134,239,172,0.12)] text-[#93AB9D]"
              }`}
            >
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: a.color }}
              />
              {a.agentName} ({a.eventCount})
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 font-mono text-[11px]">
          <button
            type="button"
            onClick={() => setIndex((i) => Math.max(0, i - 1))}
            className="rounded border border-[rgba(134,239,172,0.14)] bg-[#080E0B] p-1.5 text-[#E7F2EB]"
          >
            <SkipBack className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setPlaying((p) => !p)}
            className="rounded bg-emerald-600 px-3 py-1.5 text-white hover:bg-emerald-500"
          >
            {playing ? (
              <Pause className="h-3.5 w-3.5" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
          </button>
          <button
            type="button"
            onClick={() => setIndex((i) => Math.min(frames.length - 1, i + 1))}
            className="rounded border border-[rgba(134,239,172,0.14)] bg-[#080E0B] p-1.5 text-[#E7F2EB]"
          >
            <SkipForward className="h-3.5 w-3.5" />
          </button>
          <select
            value={speed}
            onChange={(e) => setSpeed(Number(e.target.value))}
            className="rounded border border-[rgba(134,239,172,0.14)] bg-[#080E0B] px-2 py-1 text-[10px] text-[#E7F2EB]"
          >
            <option value={0.5}>0.5×</option>
            <option value={1}>1×</option>
            <option value={2}>2×</option>
            <option value={4}>4×</option>
          </select>
          <span className="text-[#93AB9D]">
            {formatMs(current.relativeMs)} / {formatMs(timeline.totalDurationMs)}
          </span>
        </div>
      </div>

      {/* Main Stage */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
        <div className="flex flex-col gap-2 lg:col-span-8">
          <div className="relative aspect-[16/10] w-full overflow-hidden rounded-xl border border-[rgba(134,239,172,0.09)] bg-[#050907]">
            {current.screenshotEvidenceId ? (
              <img
                src={getEvidenceFileUrl(current.screenshotEvidenceId)}
                alt={current.summary}
                className="h-full w-full object-contain"
              />
            ) : (
              <div className="flex h-full flex-col items-center justify-center p-6 text-center font-mono text-xs">
                <span
                  className="mb-2 h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: current.color }}
                />
                <div className="font-semibold text-white">
                  {current.agentName} · {current.eventType}
                </div>
                <div className="mt-1 max-w-md text-[#93AB9D]">
                  {current.summary}
                </div>
              </div>
            )}

            {/* Cursor Highlight Overlay */}
            {current.cursor && (
              <>
                {current.cursor.targetRect && (
                  <div
                    className="pointer-events-none absolute rounded border-2"
                    style={{
                      left: `${(current.cursor.targetRect.x / 1280) * 100}%`,
                      top: `${(current.cursor.targetRect.y / 800) * 100}%`,
                      width: `${(current.cursor.targetRect.width / 1280) * 100}%`,
                      height: `${(current.cursor.targetRect.height / 800) * 100}%`,
                      borderColor: current.color,
                      boxShadow: `0 0 12px ${current.color}88`,
                    }}
                  />
                )}
                <div
                  className="pointer-events-none absolute transition-all duration-200"
                  style={{
                    left: `${Math.min(96, Math.max(2, (current.cursor.x / 1280) * 100))}%`,
                    top: `${Math.min(96, Math.max(2, (current.cursor.y / 800) * 100))}%`,
                  }}
                >
                  <svg width="18" height="18" viewBox="0 0 24 24">
                    <path
                      d="M3 2L20 11L12.5 13.5L9.5 21L3 2Z"
                      fill={current.color}
                      stroke="#050907"
                      strokeWidth="1.8"
                    />
                  </svg>
                  <span
                    className="ml-3 rounded-full bg-[#080E0B]/95 px-2 py-0.5 font-mono text-[9px] text-white"
                    style={{ border: `1px solid ${current.color}` }}
                  >
                    {current.agentName}
                    {current.cursor.label ? ` · ${current.cursor.label}` : ""}
                  </span>
                </div>
              </>
            )}
          </div>

          {/* Horizontal Scrubber */}
          <div className="rounded-xl border border-[rgba(134,239,172,0.09)] bg-[#0E1812] px-3 py-2">
            <input
              type="range"
              min={0}
              max={Math.max(0, frames.length - 1)}
              value={index}
              onChange={(e) => setIndex(Number(e.target.value))}
              className="w-full accent-emerald-500"
            />
            <div className="mt-1 flex h-2 gap-0.5 overflow-hidden">
              {frames.map((f, i) => (
                <button
                  key={f.index}
                  type="button"
                  onClick={() => setIndex(i)}
                  className="h-full flex-1 transition"
                  style={{
                    backgroundColor:
                      i === index
                        ? "#10b981"
                        : f.status === "fail"
                          ? "#f43f5e88"
                          : f.status === "pass"
                            ? "#10b98144"
                            : "#2a3345",
                  }}
                  title={f.summary}
                />
              ))}
            </div>
          </div>
        </div>

        {/* Step List */}
        <aside className="max-h-[420px] overflow-y-auto rounded-xl border border-[rgba(134,239,172,0.09)] bg-[#0E1812] p-2 lg:col-span-4">
          <ul className="space-y-1 font-mono text-[10px]">
            {frames.map((f, i) => (
              <li key={f.index}>
                <button
                  type="button"
                  onClick={() => setIndex(i)}
                  className={`w-full rounded border px-2.5 py-1.5 text-left transition ${
                    i === index
                      ? "border-emerald-500/50 bg-emerald-500/10 text-white"
                      : "border-[rgba(134,239,172,0.06)] bg-[#080E0B] text-[#93AB9D] hover:text-white"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span style={{ color: f.color }} className="font-semibold">
                      {f.agentName}
                    </span>
                    <span className="text-[#5e687c]">
                      {formatMs(f.relativeMs)}
                    </span>
                  </div>
                  <div className="mt-0.5 truncate">{f.summary}</div>
                </button>
              </li>
            ))}
          </ul>
        </aside>
      </div>
    </div>
  );
}
