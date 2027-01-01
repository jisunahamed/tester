import { useEffect, useState, useSyncExternalStore } from "react";
import {
  GitBranch,
  Globe,
  Monitor,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Puzzle,
  Search,
  Server,
  Settings,
  Terminal,
  WifiOff,
} from "lucide-react";
import type { RunRecord } from "@torve-qa/shared";
import {
  CommandPalette,
  type PaletteAction,
} from "./components/common/CommandPalette";
import { ToastProvider, useToast } from "./components/common/ToastProvider";
import { FixHandoffModal } from "./components/reports/FixHandoffModal";
import { TorveLogo } from "./components/ui";
import {
  fetchHealth,
  fetchRuns,
  startDemoSwarm,
  startOsPreview,
} from "./lib/core";
import { missionStore } from "./lib/mission-store";
import { MissionControlPage } from "./pages/MissionControlPage";
import { NewAuditPage } from "./pages/NewAuditPage";
import { ReportsPage } from "./pages/ReportsPage";
import { SettingsPage } from "./pages/SettingsPage";
import { TestPlanPage } from "./pages/TestPlanPage";

export type AppView = "new" | "run" | "settings";
export type RunTab = "plan" | "live" | "report";

function targetIcon(targetType: string) {
  if (targetType === "extension") return Puzzle;
  if (targetType === "cli") return Terminal;
  if (targetType === "desktop") return Monitor;
  if (targetType === "api") return Server;
  return Globe;
}

function scoreColorClass(score: number | null | undefined, gate?: string | null) {
  if (score === null || score === undefined) return "text-[#5A7365]";
  if (gate === "BLOCKED" || score < 65) return "text-[#F87171]";
  if (gate === "READY" || score >= 85) return "text-[#34D399]";
  return "text-[#FBBF24]";
}

export function App() {
  return (
    <ToastProvider>
      <AppShell />
    </ToastProvider>
  );
}

function AppShell() {
  const { pushToast } = useToast();
  const [view, setView] = useState<AppView>("new");
  const [runTab, setRunTab] = useState<RunTab>("plan");
  const [railCollapsed, setRailCollapsed] = useState(false);
  const [coreOnline, setCoreOnline] = useState(true);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [isDemoActive, setIsDemoActive] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [recentRuns, setRecentRuns] = useState<RunRecord[]>([]);
  const [handoffRunId, setHandoffRunId] = useState<string | null>(null);

  const mission = useSyncExternalStore(
    missionStore.subscribe,
    missionStore.getSnapshot
  );

  useEffect(() => {
    missionStore.start();
  }, []);

  const checkHealthNow = async () => {
    try {
      const res = await fetchHealth();
      setCoreOnline(res.ok);
    } catch {
      setCoreOnline(false);
    }
  };

  // Silent /health polling every 3s
  useEffect(() => {
    let mounted = true;
    const poll = async () => {
      try {
        const res = await fetchHealth();
        if (mounted) setCoreOnline(res.ok);
      } catch {
        if (mounted) setCoreOnline(false);
      }
    };
    void poll();
    const timer = window.setInterval(poll, 3000);
    return () => {
      mounted = false;
      window.clearInterval(timer);
    };
  }, []);

  // Load recent runs for the Audits thread rail
  const refreshRuns = () => {
    void fetchRuns(25)
      .then((list) => setRecentRuns(list))
      .catch(() => {});
  };

  useEffect(() => {
    if (!coreOnline) return;
    refreshRuns();
    const timer = window.setInterval(refreshRuns, 10000);
    return () => window.clearInterval(timer);
  }, [coreOnline, view, activeRunId]);

  // Clear ephemeral Demo marker once sessions close
  useEffect(() => {
    if (
      isDemoActive &&
      mission.sessions.length === 0 &&
      mission.controlState !== "running" &&
      mission.controlState !== "paused"
    ) {
      setIsDemoActive(false);
    }
  }, [isDemoActive, mission.sessions.length, mission.controlState]);

  // Global Ctrl+K shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const openRun = (r: RunRecord) => {
    setIsDemoActive(false);
    setActiveRunId(r.id);
    setView("run");
    if (r.status === "running" || r.status === "verifying") {
      setRunTab("live");
    } else if (r.status === "completed" || r.score !== null) {
      setRunTab("report");
    } else {
      setRunTab("plan");
    }
  };

  const handleStartDemo = async () => {
    try {
      await startDemoSwarm({ count: 6 });
      setIsDemoActive(true);
      setActiveRunId("demo-live");
      setView("run");
      setRunTab("live");
    } catch (err) {
      pushToast(
        err instanceof Error ? err.message : "Could not launch demo.",
        "error"
      );
    }
  };

  const handleStartOsPreview = async () => {
    try {
      await startOsPreview();
      setIsDemoActive(true);
      setActiveRunId("os-preview");
      setView("run");
      setRunTab("live");
    } catch (err) {
      pushToast(
        err instanceof Error ? err.message : "Could not start OS preview.",
        "error"
      );
    }
  };

  const activeRun =
    !isDemoActive && activeRunId
      ? recentRuns.find((r) => r.id === activeRunId) ?? null
      : null;
  const activeAgents = mission.sessions.length;
  const isRunLive =
    mission.controlState === "running" ||
    mission.controlState === "paused" ||
    activeAgents > 0;

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[#050907] text-[#E7F2EB]">
      {/* Ultra-Minimal Left Workspace Rail */}
      <aside
        className={`flex shrink-0 flex-col border-r border-[rgba(134,239,172,0.08)] bg-[#09100C] transition-[width] duration-200 ${
          railCollapsed ? "w-[56px]" : "w-[236px]"
        }`}
      >
        {/* 1. Brand Row */}
        <div className="flex h-12 shrink-0 items-center justify-between px-3">
          <button
            type="button"
            onClick={() => setView("new")}
            className="flex min-w-0 items-center gap-2.5 text-left"
          >
            <TorveLogo size={22} className="shrink-0" />
            {!railCollapsed && (
              <span className="truncate text-xs font-semibold tracking-tight text-[#E7F2EB]">
                Torve QA
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setRailCollapsed((c) => !c)}
            title={railCollapsed ? "Expand sidebar" : "Collapse sidebar"}
            className="rounded-md p-1 text-[#5A7365] transition hover:bg-[#14231B] hover:text-[#E7F2EB]"
          >
            {railCollapsed ? (
              <PanelLeftOpen className="h-3.5 w-3.5" />
            ) : (
              <PanelLeftClose className="h-3.5 w-3.5" />
            )}
          </button>
        </div>

        {/* 2. Primary Action: + New Audit */}
        <div className="px-2.5 pb-2">
          <button
            type="button"
            onClick={() => {
              setIsDemoActive(false);
              setView("new");
            }}
            title="New Audit"
            className={`flex w-full items-center justify-center gap-2 rounded-xl border border-[#22C55E]/25 bg-[#0F2418] text-xs font-medium text-[#34D399] transition hover:bg-[#143020] ${
              railCollapsed ? "h-8 px-0" : "h-8 px-3"
            }`}
          >
            <Plus className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
            {!railCollapsed && <span>New Audit</span>}
          </button>
        </div>

        {/* 3. Audits Thread List */}
        <div className="flex min-h-0 flex-1 flex-col pt-2">
          {!railCollapsed && (
            <div className="px-3.5 pb-1.5 font-mono text-[10px] font-medium uppercase tracking-wider text-[#5A7365]">
              Audits
            </div>
          )}

          <div className="flex-1 space-y-0.5 overflow-y-auto px-2 pb-2">
            {/* Ephemeral Live Demo / OS Preview row */}
            {isDemoActive && (
              <button
                type="button"
                onClick={() => {
                  setView("run");
                  setRunTab("live");
                }}
                className={`flex w-full items-center rounded-lg text-left transition ${
                  railCollapsed ? "justify-center p-2" : "gap-2 px-2.5 py-1.5"
                } ${
                  view === "run" && isDemoActive
                    ? "bg-[#14231B] text-[#E7F2EB]"
                    : "text-[#93AB9D] hover:bg-[#0E1812]"
                }`}
                title="Live Demo"
              >
                <span className="h-2 w-2 shrink-0 rounded-full bg-[#34D399] animate-pulse-dot" />
                {!railCollapsed && (
                  <>
                    <span className="min-w-0 flex-1 truncate text-[11px] font-medium">
                      {activeRunId === "os-preview" ? "OS Preview" : "Live Demo"}
                    </span>
                    <span className="font-mono text-[9px] text-[#34D399]">LIVE</span>
                  </>
                )}
              </button>
            )}

            {recentRuns.length === 0 && !isDemoActive ? (
              !railCollapsed && (
                <div className="px-2.5 py-2 text-[11px] text-[#5A7365]">
                  No audits yet
                </div>
              )
            ) : (
              recentRuns.map((r) => {
                const Icon = targetIcon(r.target_type);
                const selected = view === "run" && !isDemoActive && r.id === activeRunId;
                const running = r.status === "running" || r.status === "verifying";
                return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => openRun(r)}
                    title={railCollapsed ? r.project_name : undefined}
                    className={`flex w-full items-center rounded-lg text-left transition ${
                      railCollapsed ? "justify-center p-2" : "gap-2 px-2.5 py-1.5"
                    } ${
                      selected
                        ? "bg-[#14231B] text-[#E7F2EB]"
                        : "text-[#93AB9D] hover:bg-[#0E1812] hover:text-[#E7F2EB]"
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0 text-[#5A7365]" strokeWidth={1.6} />
                    {!railCollapsed && (
                      <>
                        <span className="min-w-0 flex-1 truncate text-[11px] font-medium">
                          {r.project_name}
                        </span>
                        {running ? (
                          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#34D399] animate-pulse-dot" />
                        ) : r.score !== null ? (
                          <span
                            className={`shrink-0 font-mono text-[10px] font-semibold ${scoreColorClass(
                              r.score,
                              r.release_gate
                            )}`}
                          >
                            {r.score}
                          </span>
                        ) : (
                          <span className="shrink-0 font-mono text-[9px] text-[#5A7365]">
                            Draft
                          </span>
                        )}
                      </>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* 4. Minimal Bottom Footer */}
        <div className="space-y-0.5 border-t border-[rgba(134,239,172,0.08)] p-2">
          {!coreOnline && (
            <button
              type="button"
              onClick={() => void checkHealthNow()}
              title="Core offline — click to retry"
              className={`mb-1 flex w-full items-center gap-2 rounded-lg border border-[#F87171]/35 bg-[#F87171]/12 text-[#FCA5A5] transition hover:bg-[#F87171]/20 ${
                railCollapsed ? "justify-center p-2" : "px-2.5 py-1.5 text-[11px] font-medium"
              }`}
            >
              <WifiOff className="h-3.5 w-3.5 shrink-0" />
              {!railCollapsed && <span>Core Offline</span>}
            </button>
          )}

          <button
            type="button"
            onClick={() => setView("settings")}
            title="Settings"
            className={`flex w-full items-center rounded-lg text-xs font-medium transition ${
              railCollapsed ? "justify-center p-2" : "gap-2.5 px-2.5 py-1.5"
            } ${
              view === "settings"
                ? "bg-[#14231B] text-[#E7F2EB]"
                : "text-[#93AB9D] hover:bg-[#0E1812] hover:text-[#E7F2EB]"
            }`}
          >
            <Settings className="h-3.5 w-3.5 shrink-0 text-[#5A7365]" strokeWidth={1.6} />
            {!railCollapsed && <span>Settings</span>}
          </button>

          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            title="Commands (Ctrl+K)"
            className={`flex w-full items-center rounded-lg text-xs text-[#93AB9D] transition hover:bg-[#0E1812] hover:text-[#E7F2EB] ${
              railCollapsed ? "justify-center p-2" : "justify-between px-2.5 py-1.5"
            }`}
          >
            <span className="flex items-center gap-2.5">
              <Search className="h-3.5 w-3.5 shrink-0 text-[#5A7365]" strokeWidth={1.6} />
              {!railCollapsed && <span className="font-medium">Commands</span>}
            </span>
            {!railCollapsed && (
              <kbd className="rounded border border-[rgba(134,239,172,0.12)] bg-[#0E1812] px-1 py-0.5 font-mono text-[9px] text-[#5A7365]">
                Ctrl K
              </kbd>
            )}
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Context-Aware 48px Top Bar */}
        <header className="flex h-12 shrink-0 items-center justify-between gap-4 border-b border-[rgba(134,239,172,0.08)] bg-[#09100C] px-4">
          {view === "new" && (
            <>
              <div />
              <div />
            </>
          )}

          {view === "settings" && (
            <>
              <span className="text-xs font-semibold tracking-tight text-[#E7F2EB]">
                Settings
              </span>
              <div />
            </>
          )}

          {view === "run" && (
            <>
              {/* Left: Project Name + Compact Branch/Mode Chip */}
              <div className="flex min-w-0 items-center gap-2">
                <span className="truncate text-xs font-semibold tracking-tight text-[#E7F2EB]">
                  {isDemoActive
                    ? activeRunId === "os-preview"
                      ? "OS Preview"
                      : "Live Demo"
                    : activeRun?.project_name ?? "Audit Run"}
                </span>
                {!isDemoActive && activeRun?.git_branch && (
                  <span className="hidden items-center gap-1 rounded-full border border-[rgba(134,239,172,0.1)] bg-[#080E0B] px-2 py-0.5 font-mono text-[10px] text-[#93AB9D] md:inline-flex">
                    <GitBranch className="h-2.5 w-2.5 text-[#5A7365]" />
                    {activeRun.git_branch}
                    {activeRun.git_commit ? ` @ ${activeRun.git_commit.slice(0, 7)}` : ""}
                  </span>
                )}
                {!isDemoActive &&
                  activeRun &&
                  activeRun.execution_mode !== "full" && (
                    <span className="hidden rounded-full border border-[rgba(134,239,172,0.14)] bg-[#0E1812] px-2 py-0.5 font-mono text-[10px] text-[#93AB9D] sm:inline-flex">
                      {activeRun.execution_mode === "prod_safe"
                        ? "Prod-Safe"
                        : "Override"}
                    </span>
                  )}
              </div>

              {/* Center: Crisp 3-Tab Switcher (Plan | Live | Report) */}
              {!isDemoActive && (
                <div className="flex shrink-0 items-center gap-0.5 rounded-lg border border-[rgba(134,239,172,0.1)] bg-[#080E0B] p-0.5">
                  {(
                    [
                      { key: "plan", label: "Plan" },
                      { key: "live", label: "Live" },
                      { key: "report", label: "Report" },
                    ] as const
                  ).map((t) => {
                    const active = runTab === t.key;
                    return (
                      <button
                        key={t.key}
                        type="button"
                        onClick={() => setRunTab(t.key)}
                        className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-[11px] font-medium transition ${
                          active
                            ? "bg-[#14231B] text-[#E7F2EB] ring-1 ring-[rgba(74,222,128,0.22)]"
                            : "text-[#93AB9D] hover:text-[#E7F2EB]"
                        }`}
                      >
                        {t.key === "live" && isRunLive && (
                          <span className="h-1.5 w-1.5 rounded-full bg-[#34D399] animate-pulse-dot" />
                        )}
                        <span>{t.label}</span>
                        {t.key === "report" &&
                          activeRun &&
                          activeRun.score !== null && (
                            <span
                              className={`font-mono text-[10px] font-semibold ${scoreColorClass(
                                activeRun.score,
                                activeRun.release_gate
                              )}`}
                            >
                              {activeRun.score}
                            </span>
                          )}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Right: Compact Context Telemetry (only active/completed metrics) */}
              <div className="hidden shrink-0 items-center gap-2 font-mono text-[11px] text-[#93AB9D] lg:flex">
                {isRunLive ? (
                  <>
                    <span>
                      Agents <strong className="text-[#34D399]">{activeAgents}</strong>
                    </span>
                    {mission.total > 0 && (
                      <>
                        <span className="text-[#5A7365]/60">•</span>
                        <span>
                          <strong className="text-[#E7F2EB]">
                            {mission.executed}/{mission.total}
                          </strong>
                        </span>
                      </>
                    )}
                    {mission.bugs > 0 && (
                      <>
                        <span className="text-[#5A7365]/60">•</span>
                        <span className="text-[#F87171]">
                          Bugs {mission.bugs}
                        </span>
                      </>
                    )}
                    {mission.liveCostUsd > 0 && (
                      <>
                        <span className="text-[#5A7365]/60">•</span>
                        <span className="text-[#34D399]">
                          ${mission.liveCostUsd.toFixed(2)}
                        </span>
                      </>
                    )}
                  </>
                ) : activeRun && activeRun.score !== null ? (
                  <>
                    <span className="text-[#E7F2EB]">
                      {activeRun.score}/100
                    </span>
                    {activeRun.release_gate && (
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[9px] font-bold ${
                          activeRun.release_gate === "READY"
                            ? "border-[#22C55E]/35 bg-[#22C55E]/12 text-[#34D399]"
                            : activeRun.release_gate === "BLOCKED"
                              ? "border-[#F87171]/35 bg-[#F87171]/12 text-[#F87171]"
                              : "border-[#FBBF24]/35 bg-[#FBBF24]/12 text-[#FBBF24]"
                        }`}
                      >
                        {activeRun.release_gate === "NEEDS_FIXES"
                          ? "NEEDS FIXES"
                          : activeRun.release_gate}
                      </span>
                    )}
                    <span className="text-[#5A7365]">
                      ${(activeRun.total_cost_usd ?? 0).toFixed(2)}
                    </span>
                  </>
                ) : null}
              </div>
            </>
          )}
        </header>

        {/* Active View */}
        <main className="min-h-0 flex-1 overflow-y-auto bg-[#050907]">
          {view === "new" && (
            <NewAuditPage
              coreOnline={coreOnline}
              onPlanCreated={(runId) => {
                setIsDemoActive(false);
                setActiveRunId(runId);
                refreshRuns();
                setView("run");
                setRunTab("plan");
              }}
              onWatchDemo={() => void handleStartDemo()}
            />
          )}

          {view === "settings" && (
            <div className="p-5">
              <SettingsPage
                coreOnline={coreOnline}
                onStartOsPreview={() => void handleStartOsPreview()}
              />
            </div>
          )}

          {view === "run" && runTab === "plan" && !isDemoActive && (
            <div className="h-full p-4">
              <TestPlanPage
                coreOnline={coreOnline}
                activeRunId={activeRunId}
                onSelectRun={(id) => {
                  setActiveRunId(id);
                  refreshRuns();
                }}
                onLaunchMissionControl={(id) => {
                  setActiveRunId(id);
                  setRunTab("live");
                }}
              />
            </div>
          )}

          {view === "run" && (runTab === "live" || isDemoActive) && (
            <div className="h-full p-3">
              <MissionControlPage
                coreOnline={coreOnline}
                snapshot={mission}
                activeRun={activeRun}
                onViewPlan={() => setRunTab("plan")}
                onNavigateReports={(runId) => {
                  setIsDemoActive(false);
                  setActiveRunId(runId);
                  refreshRuns();
                  setRunTab("report");
                }}
              />
            </div>
          )}

          {view === "run" && runTab === "report" && !isDemoActive && (
            <div className="p-4">
              <ReportsPage
                coreOnline={coreOnline}
                activeRunId={activeRunId}
                onSelectRun={(id) => {
                  setActiveRunId(id);
                  refreshRuns();
                }}
                onNavigateTestPlan={(runId) => {
                  setActiveRunId(runId);
                  refreshRuns();
                  setRunTab("plan");
                }}
                onNavigateMissionControl={(runId) => {
                  setActiveRunId(runId);
                  refreshRuns();
                  setRunTab("live");
                }}
              />
            </div>
          )}
        </main>
      </div>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        runs={recentRuns}
        onSelectRun={(runId) => {
          const found = recentRuns.find((r) => r.id === runId);
          if (found) {
            openRun(found);
          } else {
            setActiveRunId(runId);
            setView("run");
            setRunTab("report");
          }
        }}
        baseActions={
          [
            {
              id: "nav-new",
              label: "New Audit",
              group: "Navigation",
              onSelect: () => {
                setIsDemoActive(false);
                setView("new");
              },
            },
            {
              id: "nav-settings",
              label: "Settings",
              group: "Navigation",
              onSelect: () => setView("settings"),
            },
            {
              id: "action-demo",
              label: "Watch 6-Agent Live Demo",
              group: "Actions",
              onSelect: () => void handleStartDemo(),
            },
            {
              id: "action-os-preview",
              label: "Launch Read-Only OS Preview",
              group: "Actions",
              onSelect: () => void handleStartOsPreview(),
            },
            ...(activeRunId && !isDemoActive
              ? [
                  {
                    id: "action-handoff",
                    label: "Open Fix Handoff",
                    group: "Actions",
                    hint: activeRun?.project_name ?? activeRunId,
                    onSelect: () => setHandoffRunId(activeRunId),
                  },
                ]
              : []),
          ] as PaletteAction[]
        }
      />

      {handoffRunId && (
        <FixHandoffModal
          runId={handoffRunId}
          repoPath={activeRun?.repo_path}
          onClose={() => setHandoffRunId(null)}
        />
      )}
    </div>
  );
}
