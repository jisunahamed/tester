import { useState } from "react";
import {
  Activity,
  ArrowRight,
  ListChecks,
  Pause,
  Play,
  Sparkles,
  Square,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import type { RunRecord } from "@torve-qa/shared";
import { ActivityFeed } from "../components/mission/ActivityFeed";
import { BrowserTile } from "../components/mission/BrowserTile";
import { FocusStage } from "../components/mission/FocusStage";
import { FixHandoffModal } from "../components/reports/FixHandoffModal";
import { Badge, Button } from "../components/ui";
import {
  abortRun,
  pauseRun,
  resumeRun,
  startRun,
} from "../lib/core";
import { missionStore, type MissionSnapshot } from "../lib/mission-store";

type GridDensity = "auto" | "2x2" | "3x2" | "5x2";

interface MissionControlPageProps {
  coreOnline: boolean;
  snapshot: MissionSnapshot;
  activeRun: RunRecord | null;
  onViewPlan: () => void;
  onNavigateReports: (runId: string) => void;
}

function getGridClasses(density: GridDensity, count: number): string {
  if (density === "2x2") return "grid-cols-1 sm:grid-cols-2";
  if (density === "3x2") return "grid-cols-1 sm:grid-cols-2 xl:grid-cols-3";
  if (density === "5x2") return "grid-cols-2 md:grid-cols-3 xl:grid-cols-5";
  if (count <= 2) return "grid-cols-1 md:grid-cols-2";
  if (count <= 4) return "grid-cols-1 sm:grid-cols-2";
  if (count <= 6) return "grid-cols-1 sm:grid-cols-2 xl:grid-cols-3";
  return "grid-cols-2 md:grid-cols-3 xl:grid-cols-5";
}

export function MissionControlPage({
  coreOnline,
  snapshot,
  activeRun,
  onViewPlan,
  onNavigateReports,
}: MissionControlPageProps) {
  const [density, setDensity] = useState<GridDensity>("auto");
  const [showFeed, setShowFeed] = useState(false);
  const [showCases, setShowCases] = useState(false);
  const [showFixHandoff, setShowFixHandoff] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isRunning =
    snapshot.controlState === "running" || snapshot.controlState === "paused";
  const isPaused = snapshot.controlState === "paused";
  const hasSessions = snapshot.sessions.length > 0;
  const focusedSession = snapshot.focusedSessionId
    ? snapshot.sessions.find((s) => s.sessionId === snapshot.focusedSessionId) ??
      null
    : null;

  async function handleRunAudit() {
    const targetId = activeRun?.id ?? snapshot.activeRunId;
    if (!targetId) return;
    setStarting(true);
    setError(null);
    try {
      await missionStore.hydrateRunTestCases(targetId);
      await startRun(targetId);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not start audit."
      );
    } finally {
      setStarting(false);
    }
  }

  async function handlePauseResume() {
    if (!snapshot.activeRunId) return;
    if (isPaused) {
      await resumeRun(snapshot.activeRunId);
    } else {
      await pauseRun(snapshot.activeRunId);
    }
  }

  async function handleAbort() {
    if (!snapshot.activeRunId) return;
    await abortRun(snapshot.activeRunId);
  }

  return (
    <div className="relative flex h-full min-h-0 flex-col gap-3 bg-[#050907]">
      {error && (
        <div className="rounded-xl border border-[#F87171]/35 bg-[#F87171]/10 px-4 py-2 text-xs text-[#FECACA]">
          {error}
        </div>
      )}

      {/* Completed Audit Verdict Bar */}
      {snapshot.analysis && !isRunning && (
        <div className="animate-fade-in space-y-3 rounded-2xl border border-[rgba(134,239,172,0.14)] bg-[#0E1812] p-4 shadow-xl">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <div className="font-mono text-2xl font-bold text-[#E7F2EB]">
                {snapshot.analysis.scoreBreakdown.finalScore}
                <span className="text-xs font-normal text-[#5A7365]">/100</span>
              </div>
              <Badge
                tone={
                  snapshot.analysis.scoreBreakdown.releaseGate === "READY"
                    ? "emerald"
                    : snapshot.analysis.scoreBreakdown.releaseGate === "BLOCKED"
                      ? "crimson"
                      : "amber"
                }
                dot
              >
                {snapshot.analysis.scoreBreakdown.releaseGate === "NEEDS_FIXES"
                  ? "NEEDS FIXES"
                  : snapshot.analysis.scoreBreakdown.releaseGate}
              </Badge>
              {snapshot.analysis.scoreBreakdown.cappedByBlocker && (
                <span className="font-mono text-[11px] text-[#F87171]">
                  Capped from{" "}
                  {Math.round(snapshot.analysis.scoreBreakdown.rawScore)} due to
                  Critical Blocker
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setShowFixHandoff(true)}
              >
                <Wrench className="h-3.5 w-3.5 text-[#38BDF8]" />
                Fix Handoff
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={() => onNavigateReports(snapshot.analysis!.runId)}
              >
                Open Report <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            {snapshot.analysis.scoreBreakdown.categories.map((cat) => {
              const pct =
                cat.applicable && cat.effectiveWeight > 0
                  ? Math.round((cat.earnedPoints / cat.effectiveWeight) * 100)
                  : 0;
              return (
                <div
                  key={cat.key}
                  className="rounded-lg border border-[rgba(134,239,172,0.08)] bg-[#080E0B] p-2"
                >
                  <div className="flex items-center justify-between font-mono text-[9px] text-[#93AB9D]">
                    <span className="truncate">{cat.key.toUpperCase()}</span>
                    <span>{cat.applicable ? `${pct}%` : "N/A"}</span>
                  </div>
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[#14231B]">
                    <div
                      className={`h-full rounded-full ${
                        !cat.applicable
                          ? "bg-[#5A7365]/30"
                          : pct >= 85
                            ? "bg-[#34D399]"
                            : pct >= 60
                              ? "bg-[#FBBF24]"
                              : "bg-[#F87171]"
                      }`}
                      style={{ width: `${cat.applicable ? pct : 0}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Cinema Live Stage */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <div
          className={`min-h-0 flex-1 overflow-y-auto ${
            hasSessions || isRunning ? "pb-16" : ""
          }`}
        >
          {focusedSession ? (
            <FocusStage
              session={focusedSession}
              allSessions={snapshot.sessions}
              actions={snapshot.sessionActions[focusedSession.sessionId] ?? []}
              errors={snapshot.sessionErrors[focusedSession.sessionId] ?? []}
              onBackToGrid={() => missionStore.sendFocus(null)}
              onSelectSession={(id) => missionStore.sendFocus(id)}
            />
          ) : !hasSessions ? (
            /* Calm Idle Planned Card — zero dock, zero feed, zero duplicate demo CTA */
            <div className="flex h-full min-h-[340px] flex-col items-center justify-center px-6">
              <div className="w-full max-w-md rounded-2xl border border-[rgba(134,239,172,0.1)] bg-[#0C1510] p-7 text-center shadow-xl">
                <h2 className="text-base font-semibold tracking-tight text-[#E7F2EB]">
                  {activeRun?.project_name ?? "Audit Ready"}
                </h2>
                <p className="mt-1.5 text-xs text-[#93AB9D]">
                  {snapshot.total > 0
                    ? `${snapshot.total} test cases ready to execute`
                    : "Your audit plan is ready to run"}
                </p>
                <div className="mt-6 flex flex-col items-center gap-2.5">
                  <Button
                    variant="primary"
                    size="md"
                    loading={starting}
                    disabled={!coreOnline || (!activeRun && !snapshot.activeRunId)}
                    onClick={() => void handleRunAudit()}
                    className="w-full max-w-[200px]"
                  >
                    {!starting && <Play className="h-3.5 w-3.5" />}
                    Run Audit
                  </Button>
                  <button
                    type="button"
                    onClick={onViewPlan}
                    className="text-xs text-[#5A7365] transition hover:text-[#93AB9D]"
                  >
                    View Plan
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div
              className={`grid gap-3 ${getGridClasses(
                density,
                snapshot.sessions.length
              )}`}
            >
              {snapshot.sessions.map((session) => (
                <BrowserTile
                  key={session.sessionId}
                  session={session}
                  onFocus={(id) => missionStore.sendFocus(id)}
                />
              ))}
            </div>
          )}
        </div>

        {/* Slide-Over Activity Feed Drawer (Closed by Default) */}
        {showFeed && (
          <div className="absolute bottom-14 right-0 top-0 z-30 w-80 max-w-full shadow-2xl backdrop-blur-md">
            <ActivityFeed
              entries={snapshot.activity}
              sessions={snapshot.sessions}
              onClear={() => missionStore.clearActivity()}
              onClose={() => setShowFeed(false)}
            />
          </div>
        )}

        {/* Slide-Over Test Cases Drawer (Closed by Default) */}
        {showCases && (
          <div className="animate-fade-in absolute bottom-14 left-0 right-0 z-20 max-h-48 overflow-y-auto rounded-2xl border border-[rgba(134,239,172,0.14)] bg-[#09110D]/95 p-3 shadow-2xl backdrop-blur-md">
            <div className="mb-2 flex items-center justify-between px-1">
              <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[#93AB9D]">
                Test Cases ({snapshot.executed}/{snapshot.total})
              </span>
              <button
                type="button"
                onClick={() => setShowCases(false)}
                className="rounded p-1 text-[#5A7365] hover:bg-[#14231B] hover:text-[#E7F2EB]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {snapshot.testCases.map((tc) => {
                const tone =
                  tc.status === "pass"
                    ? "border-[#22C55E]/35 bg-[#22C55E]/10 text-[#34D399]"
                    : tc.status === "fail"
                      ? "border-[#F87171]/35 bg-[#F87171]/10 text-[#F87171]"
                      : tc.status === "partial"
                        ? "border-[#FBBF24]/35 bg-[#FBBF24]/10 text-[#FBBF24]"
                        : tc.status === "running"
                          ? "border-[#38BDF8]/35 bg-[#38BDF8]/10 text-[#38BDF8]"
                          : "border-[rgba(134,239,172,0.1)] bg-[#080E0B] text-[#93AB9D]";
                return (
                  <div
                    key={tc.id}
                    title={tc.actual ?? tc.title}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[10px] ${tone}`}
                  >
                    <span className="font-semibold">{tc.code}</span>
                    <span className="uppercase">{tc.status}</span>
                    {tc.cache_hit === 1 && (
                      <Zap className="h-2.5 w-2.5 text-[#FBBF24]" />
                    )}
                    {(tc.healed_count ?? 0) > 0 && (
                      <Sparkles className="h-2.5 w-2.5 text-[#38BDF8]" />
                    )}
                  </div>
                );
              })}
              {snapshot.testCases.length === 0 && (
                <span className="text-xs text-[#5A7365]">
                  No test cases loaded for this stream.
                </span>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Single-Row Floating Command Dock — ONLY rendered when active/live */}
      {(hasSessions || isRunning) && (
        <div className="pointer-events-none absolute bottom-3 left-1/2 z-40 -translate-x-1/2">
          <div className="pointer-events-auto flex flex-nowrap items-center gap-1.5 whitespace-nowrap rounded-full border border-[rgba(134,239,172,0.16)] bg-[#0A130E]/92 px-2.5 py-1.5 shadow-2xl backdrop-blur-md">
            {/* Grid Density */}
            <div className="flex shrink-0 items-center gap-0.5 rounded-full bg-[#080E0B] p-0.5">
              {(["auto", "2x2", "3x2", "5x2"] as GridDensity[]).map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setDensity(d)}
                  className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-medium uppercase transition ${
                    density === d
                      ? "bg-[#14231B] text-[#34D399]"
                      : "text-[#5A7365] hover:text-[#E7F2EB]"
                  }`}
                >
                  {d}
                </button>
              ))}
            </div>

            <span className="h-4 w-px shrink-0 bg-[rgba(134,239,172,0.12)]" />

            {/* Pause / Resume + Stop */}
            {isRunning && (
              <button
                type="button"
                onClick={() => void handlePauseResume()}
                className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium text-[#E7F2EB] transition hover:bg-[#14231B]"
              >
                {isPaused ? (
                  <>
                    <Play className="h-3 w-3 text-[#34D399]" /> Resume
                  </>
                ) : (
                  <>
                    <Pause className="h-3 w-3 text-[#FBBF24]" /> Pause
                  </>
                )}
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleAbort()}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium text-[#FCA5A5] transition hover:bg-[#F87171]/15"
            >
              <Square className="h-3 w-3" /> Stop
            </button>

            <span className="h-4 w-px shrink-0 bg-[rgba(134,239,172,0.12)]" />

            {/* Overlay Toggles */}
            <button
              type="button"
              onClick={() => setShowCases((prev) => !prev)}
              className={`inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2.5 font-mono text-[10px] font-medium transition ${
                showCases
                  ? "bg-[#14231B] text-[#34D399]"
                  : "text-[#93AB9D] hover:bg-[#14231B] hover:text-[#E7F2EB]"
              }`}
            >
              <ListChecks className="h-3.5 w-3.5" />
              {snapshot.executed}/{snapshot.total}
            </button>
            <button
              type="button"
              onClick={() => setShowFeed((prev) => !prev)}
              className={`inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium transition ${
                showFeed
                  ? "bg-[#14231B] text-[#34D399]"
                  : "text-[#93AB9D] hover:bg-[#14231B] hover:text-[#E7F2EB]"
              }`}
            >
              <Activity className="h-3.5 w-3.5" />
              Feed
            </button>
          </div>
        </div>
      )}

      {showFixHandoff && snapshot.analysis && (
        <FixHandoffModal
          runId={snapshot.analysis.runId}
          repoPath={activeRun?.repo_path}
          onClose={() => setShowFixHandoff(false)}
        />
      )}
    </div>
  );
}
