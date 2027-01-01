import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Play,
  Plus,
  Save,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import type {
  AgentType,
  RunRecord,
  TestCaseRecord,
  TestCategory,
  TestPriority,
} from "@torve-qa/shared";
import {
  addCustomTestCase,
  deleteTestCase,
  fetchRunDetail,
  fetchRuns,
  patchTestCase,
  startRun,
} from "../lib/core";
import { missionStore } from "../lib/mission-store";
import { SmartRetestModal } from "../components/reports/SmartRetestModal";
import { Badge, Button, EmptyState, Input, Select, Textarea } from "../components/ui";
import { useToast } from "../components/common/ToastProvider";

interface TestPlanPageProps {
  coreOnline: boolean;
  activeRunId: string | null;
  onSelectRun: (runId: string) => void;
  onLaunchMissionControl: (runId: string) => void;
}

const CATEGORIES: TestCategory[] = [
  "requirement",
  "functional",
  "negative",
  "edge",
  "ui",
  "api",
  "db_rls",
  "security",
];

const AGENT_TYPES: AgentType[] = [
  "requirements_auditor",
  "browser_functional",
  "ui_inspector",
  "api_fuzzer",
  "db_rls",
  "security_hygiene",
  "extension_runner",
  "cli_runner",
  "os_desktop",
];

function safeParseArray(json?: string): string[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function statusTone(status: string): "emerald" | "crimson" | "amber" | "sky" | "neutral" {
  if (status === "pass") return "emerald";
  if (status === "fail") return "crimson";
  if (status === "partial") return "amber";
  if (status === "running") return "sky";
  return "neutral";
}

export function TestPlanPage({
  coreOnline,
  activeRunId,
  onSelectRun,
  onLaunchMissionControl,
}: TestPlanPageProps) {
  const { pushToast } = useToast();
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [run, setRun] = useState<RunRecord | null>(null);
  const [testCases, setTestCases] = useState<TestCaseRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [categoryFilter, setCategoryFilter] = useState("all");
  const [agentFilter, setAgentFilter] = useState("all");
  const [priorityFilter, setPriorityFilter] = useState("all");
  const [query, setQuery] = useState("");

  const [showAddModal, setShowAddModal] = useState(false);
  const [showSmartRetest, setShowSmartRetest] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newCategory, setNewCategory] = useState<TestCategory>("functional");
  const [newAgent, setNewAgent] = useState<AgentType>("browser_functional");
  const [newPriority, setNewPriority] = useState<TestPriority>("p1");
  const [newRoute, setNewRoute] = useState("");
  const [newSteps, setNewSteps] = useState("");
  const [newExpected, setNewExpected] = useState("");
  const [editTitle, setEditTitle] = useState("");
  const [editExpected, setEditExpected] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!coreOnline) return;
    void fetchRuns().then((list) => {
      setRuns(list);
      if (!activeRunId && list.length > 0) {
        onSelectRun(list[0].id);
      }
    });
  }, [coreOnline, activeRunId, onSelectRun]);

  useEffect(() => {
    if (!coreOnline || !activeRunId) return;
    void fetchRunDetail(activeRunId)
      .then((res) => {
        setRun(res.run);
        setTestCases(res.testCases);
        setSelectedId((prev) =>
          res.testCases.some((t) => t.id === prev) ? prev : null
        );
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : "Failed to load run.");
      });
  }, [coreOnline, activeRunId]);

  const selectedTc = useMemo(
    () => testCases.find((t) => t.id === selectedId) ?? null,
    [testCases, selectedId]
  );

  useEffect(() => {
    if (selectedTc) {
      setEditTitle(selectedTc.title);
      setEditExpected(selectedTc.expected);
    }
  }, [selectedTc]);

  const filteredCases = useMemo(() => {
    const q = query.trim().toLowerCase();
    return testCases.filter((tc) => {
      if (categoryFilter !== "all" && tc.category !== categoryFilter) return false;
      if (agentFilter !== "all" && tc.agent_type !== agentFilter) return false;
      if (priorityFilter !== "all" && tc.priority !== priorityFilter) return false;
      if (!q) return true;
      return (
        tc.code.toLowerCase().includes(q) ||
        tc.title.toLowerCase().includes(q) ||
        (tc.target_route?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [testCases, categoryFilter, agentFilter, priorityFilter, query]);

  async function handleAddCustom(e: React.FormEvent) {
    e.preventDefault();
    if (!run || !newTitle.trim() || !newExpected.trim()) return;
    setError(null);
    try {
      const steps = newSteps
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      const created = await addCustomTestCase(run.id, {
        title: newTitle.trim(),
        category: newCategory,
        agentType: newAgent,
        priority: newPriority,
        dependsOn: [],
        requirementIds: [],
        steps: steps.length > 0 ? steps : ["Execute target flow."],
        expected: newExpected.trim(),
        requiresDestructive: false,
        targetRoute: newRoute.trim() || undefined,
      });
      setTestCases((prev) => [...prev, created]);
      setSelectedId(created.id);
      setShowAddModal(false);
      setNewTitle("");
      setNewRoute("");
      setNewSteps("");
      setNewExpected("");
      pushToast(`Added ${created.code}`, "success");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add test case.");
    }
  }

  async function handleSaveEdit() {
    if (!run || !selectedTc) return;
    setSavingEdit(true);
    try {
      const updated = await patchTestCase(run.id, selectedTc.id, {
        title: editTitle.trim(),
        expected: editExpected.trim(),
      });
      setTestCases((prev) =>
        prev.map((tc) => (tc.id === updated.id ? updated : tc))
      );
      pushToast(`Updated ${updated.code}`, "success");
    } catch (err) {
      pushToast(
        err instanceof Error ? err.message : "Failed to save changes.",
        "error"
      );
    } finally {
      setSavingEdit(false);
    }
  }

  async function handleDelete(tcId: string) {
    if (!run) return;
    try {
      await deleteTestCase(run.id, tcId);
      setTestCases((prev) => prev.filter((tc) => tc.id !== tcId));
      if (selectedId === tcId) setSelectedId(null);
      pushToast("Test case deleted", "info");
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to delete test case."
      );
    }
  }

  if (!run && runs.length === 0) {
    return (
      <div className="mx-auto max-w-xl py-10">
        <EmptyState
          icon={<Zap className="h-5 w-5" />}
          title="No Test Plans Yet"
          description="Open New Audit to run zero-LLM project discovery and generate your first Master QA Test Plan."
        />
      </div>
    );
  }

  return (
    <div className="animate-fade-in flex h-full min-h-0 flex-col gap-3">
      {/* Single-Row Action Bar (Left: Search & Filters | Right: Actions) */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search test cases..."
            className="w-52 py-1.5"
          />
          <Select
            mono
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
          >
            <option value="all">Category</option>
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Select>
          <Select
            mono
            value={agentFilter}
            onChange={(e) => setAgentFilter(e.target.value)}
          >
            <option value="all">Agent</option>
            {AGENT_TYPES.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </Select>
          <Select
            mono
            value={priorityFilter}
            onChange={(e) => setPriorityFilter(e.target.value)}
          >
            <option value="all">Priority</option>
            <option value="p0">P0</option>
            <option value="p1">P1</option>
            <option value="p2">P2</option>
          </Select>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setShowAddModal(true)}
          >
            <Plus className="h-3.5 w-3.5" /> Add
          </Button>
          {run?.repo_path && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setShowSmartRetest(true)}
            >
              <Zap className="h-3.5 w-3.5 text-[#FBBF24]" /> Smart Retest
            </Button>
          )}
          {run && (
            <Button
              variant="primary"
              size="sm"
              onClick={async () => {
                setError(null);
                try {
                  await missionStore.hydrateRunTestCases(run.id);
                  await startRun(run.id);
                  onLaunchMissionControl(run.id);
                } catch (err) {
                  setError(
                    err instanceof Error ? err.message : "Failed to start audit."
                  );
                }
              }}
            >
              <Play className="h-3.5 w-3.5" /> Run Audit
            </Button>
          )}
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-[#F87171]/35 bg-[#F87171]/10 px-4 py-2 text-xs text-[#FECACA]">
          {error}
        </div>
      )}

      {/* Split-Pane Matrix */}
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-12">
        {/* Left List */}
        <div
          className={`min-h-0 overflow-y-auto rounded-xl border border-[rgba(134,239,172,0.08)] bg-[#0E1812] ${
            selectedTc ? "lg:col-span-7" : "lg:col-span-12"
          }`}
        >
          <div className="divide-y divide-[rgba(134,239,172,0.06)]">
            {filteredCases.map((tc) => {
              const active = tc.id === selectedId;
              const deps = safeParseArray(tc.depends_on_json);
              return (
                <button
                  key={tc.id}
                  type="button"
                  onClick={() => setSelectedId(active ? null : tc.id)}
                  className={`flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition ${
                    active ? "bg-[#14231B]" : "hover:bg-[#14231B]/50"
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[11px] font-semibold text-[#34D399]">
                        {tc.code}
                      </span>
                      <span className="truncate text-xs font-medium text-[#E7F2EB]">
                        {tc.title}
                      </span>
                      {tc.requires_destructive === 1 && (
                        <AlertTriangle className="h-3 w-3 shrink-0 text-[#FBBF24]" />
                      )}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-[#5A7365]">
                      <span>{tc.category}</span>
                      <span>·</span>
                      <span>{tc.agent_type}</span>
                      {tc.target_route && (
                        <>
                          <span>·</span>
                          <span className="text-[#93AB9D]">{tc.target_route}</span>
                        </>
                      )}
                      {deps.length > 0 && (
                        <span className="text-[#38BDF8]">
                          deps: {deps.join(", ")}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Badge tone="neutral">{tc.priority.toUpperCase()}</Badge>
                    <Badge tone={statusTone(tc.status)} dot>
                      {tc.status}
                    </Badge>
                  </div>
                </button>
              );
            })}
            {filteredCases.length === 0 && (
              <div className="p-8 text-center text-xs text-[#5A7365]">
                No test cases match the current filters.
              </div>
            )}
          </div>
        </div>

        {/* Right Inspector & Editor */}
        {selectedTc && (
          <aside className="animate-slide-in-right flex min-h-0 flex-col overflow-hidden rounded-xl border border-[rgba(134,239,172,0.12)] bg-[#0E1812] lg:col-span-5">
            <div className="flex items-center justify-between border-b border-[rgba(134,239,172,0.08)] px-4 py-3">
              <div className="flex items-center gap-2">
                <span className="font-mono text-xs font-bold text-[#34D399]">
                  {selectedTc.code}
                </span>
                <Badge tone={statusTone(selectedTc.status)} dot>
                  {selectedTc.status}
                </Badge>
              </div>
              <button
                type="button"
                onClick={() => setSelectedId(null)}
                className="rounded-md p-1 text-[#5A7365] hover:bg-[#14231B] hover:text-[#E7F2EB]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-4 text-xs">
              <div>
                <label className="mb-1 block font-mono text-[10px] uppercase text-[#5A7365]">
                  Title
                </label>
                <Input
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                />
              </div>

              <div>
                <label className="mb-1 block font-mono text-[10px] uppercase text-[#5A7365]">
                  Expected Result
                </label>
                <Textarea
                  rows={2}
                  value={editExpected}
                  onChange={(e) => setEditExpected(e.target.value)}
                />
              </div>

              <div>
                <div className="mb-1.5 font-mono text-[10px] uppercase text-[#5A7365]">
                  Steps
                </div>
                <ol className="list-decimal space-y-1 pl-4 text-[11px] text-[#93AB9D]">
                  {safeParseArray(selectedTc.steps_json).map((step, i) => (
                    <li key={i}>{step}</li>
                  ))}
                </ol>
              </div>

              {selectedTc.actual && (
                <div>
                  <div className="mb-1 font-mono text-[10px] uppercase text-[#5A7365]">
                    Actual Result
                  </div>
                  <div className="rounded-lg border border-[rgba(134,239,172,0.08)] bg-[#080E0B] p-2.5 font-mono text-[11px] text-[#E7F2EB]">
                    {selectedTc.actual}
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center justify-between border-t border-[rgba(134,239,172,0.08)] bg-[#09100C] px-4 py-2.5">
              <Button
                variant="danger"
                size="xs"
                onClick={() => void handleDelete(selectedTc.id)}
              >
                <Trash2 className="h-3.5 w-3.5" /> Delete
              </Button>
              <Button
                variant="primary"
                size="xs"
                loading={savingEdit}
                onClick={() => void handleSaveEdit()}
              >
                <Save className="h-3.5 w-3.5" /> Save Changes
              </Button>
            </div>
          </aside>
        )}
      </div>

      {/* Add Custom Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm">
          <form
            onSubmit={(e) => void handleAddCustom(e)}
            className="animate-fade-in w-full max-w-lg rounded-2xl border border-[rgba(134,239,172,0.14)] bg-[#0E1812] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[rgba(134,239,172,0.08)] px-4 py-3">
              <h2 className="text-sm font-semibold text-[#E7F2EB]">
                Add Custom Test Case
              </h2>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="rounded p-1 text-[#5A7365] hover:text-[#E7F2EB]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3 p-4">
              <Input
                required
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="Test case title"
              />
              <div className="grid grid-cols-3 gap-2">
                <Select
                  mono
                  value={newCategory}
                  onChange={(e) => setNewCategory(e.target.value as TestCategory)}
                >
                  {CATEGORIES.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </Select>
                <Select
                  mono
                  value={newAgent}
                  onChange={(e) => setNewAgent(e.target.value as AgentType)}
                >
                  {AGENT_TYPES.map((a) => (
                    <option key={a} value={a}>{a}</option>
                  ))}
                </Select>
                <Select
                  mono
                  value={newPriority}
                  onChange={(e) => setNewPriority(e.target.value as TestPriority)}
                >
                  <option value="p0">P0</option>
                  <option value="p1">P1</option>
                  <option value="p2">P2</option>
                </Select>
              </div>
              <Input
                mono
                value={newRoute}
                onChange={(e) => setNewRoute(e.target.value)}
                placeholder="Target route (optional, e.g. /checkout)"
              />
              <Textarea
                rows={3}
                value={newSteps}
                onChange={(e) => setNewSteps(e.target.value)}
                placeholder="One step per line..."
              />
              <Input
                required
                value={newExpected}
                onChange={(e) => setNewExpected(e.target.value)}
                placeholder="Expected outcome"
              />
            </div>
            <div className="flex justify-end gap-2 border-t border-[rgba(134,239,172,0.08)] bg-[#09100C] px-4 py-3">
              <Button variant="ghost" size="sm" onClick={() => setShowAddModal(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" size="sm">
                Add Test Case
              </Button>
            </div>
          </form>
        </div>
      )}

      {showSmartRetest && run && (
        <SmartRetestModal
          baseRunId={run.id}
          onClose={() => setShowSmartRetest(false)}
          onCreatedPlan={(newRunId) => {
            setShowSmartRetest(false);
            onSelectRun(newRunId);
          }}
          onStartedRun={(newRunId) => {
            setShowSmartRetest(false);
            onSelectRun(newRunId);
            onLaunchMissionControl(newRunId);
          }}
        />
      )}
    </div>
  );
}
