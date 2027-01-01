import { useEffect, useState } from "react";
import {
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  Monitor,
  Plug,
  Plus,
  RefreshCw,
  Save,
  ServerCrash,
  Trash2,
  XCircle,
  Zap,
} from "lucide-react";
import type {
  ActionCacheStats,
  CloudSandboxSettings,
  McpServerConfig,
  ModelPreset,
  ModelPresetsConfig,
  ModelRole,
  ModelTestResponse,
  SandboxCapabilities,
  SystemDoctorReport,
  TorveModelInfo,
} from "@torve-qa/shared";
import {
  clearActionCache,
  CORE_HTTP_URL,
  deleteCacheEntry,
  fetchCacheStats,
  fetchCloudSandboxSettings,
  fetchMcpServers,
  fetchModelPresets,
  fetchModels,
  fetchSandboxCapabilities,
  fetchSettings,
  fetchSystemDoctor,
  saveCloudSandboxSettings,
  saveMcpServers,
  saveModelPresets,
  saveSettings,
  testMcpServer,
  testModelConnection,
} from "../lib/core";

interface SettingsPageProps {
  coreOnline: boolean;
  onStartOsPreview?: () => void;
}

const DEFAULT_BASE_URL = "https://api.torveai.com/v1";

const ROLE_META: Array<{ role: ModelRole; label: string; hint: string }> = [
  { role: "orchestrator", label: "Orchestrator", hint: "Planning & synthesis" },
  { role: "browser_fast", label: "Browser Fast", hint: "High-speed DOM actions" },
  { role: "vision", label: "Vision Inspector", hint: "Screenshot analysis" },
  { role: "api_db", label: "API & DB", hint: "HTTP & SQL verification" },
  { role: "code_audit", label: "Code Audit", hint: "Static & diff checks" },
];

const PRESET_TABS: Array<{ key: ModelPreset; label: string }> = [
  { key: "eco", label: "Eco" },
  { key: "balanced", label: "Balanced" },
  { key: "deep", label: "Deep" },
];

export function SettingsPage({
  coreOnline,
  onStartOsPreview,
}: SettingsPageProps) {
  const [baseUrl, setBaseUrl] = useState(DEFAULT_BASE_URL);
  const [apiKey, setApiKey] = useState("");
  const [executionMode, setExecutionMode] = useState("prod_safe");
  const [modelPreset, setModelPreset] = useState<ModelPreset>("balanced");
  const [showKey, setShowKey] = useState(false);

  const [models, setModels] = useState<TorveModelInfo[]>([]);
  const [modelsSource, setModelsSource] = useState<"live" | "cache" | "seed">(
    "seed"
  );
  const [loadingModels, setLoadingModels] = useState(false);

  const [presets, setPresets] = useState<ModelPresetsConfig | null>(null);
  const [activePresetTab, setActivePresetTab] =
    useState<ModelPreset>("balanced");
  const [maxBudgetStr, setMaxBudgetStr] = useState("5.00");

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ModelTestResponse | null>(null);

  const [mcpServers, setMcpServers] = useState<McpServerConfig[]>([]);
  const [mcpTestResults, setMcpTestResults] = useState<
    Record<
      string,
      {
        ok: boolean;
        latencyMs: number;
        tools: Array<{ name: string; description: string }>;
        error?: string;
      }
    >
  >({});
  const [testingMcpId, setTestingMcpId] = useState<string | null>(null);

  const [sandboxCaps, setSandboxCaps] = useState<SandboxCapabilities | null>(
    null
  );
  const [cloudUrl, setCloudUrl] = useState("");
  const [cloudKey, setCloudKey] = useState("");
  const [cloudProvider, setCloudProvider] = useState<
    "e2b_compatible" | "custom_http"
  >("e2b_compatible");
  const [cacheStats, setCacheStats] = useState<ActionCacheStats | null>(null);
  const [doctor, setDoctor] = useState<SystemDoctorReport | null>(null);
  const [loadingDoctor, setLoadingDoctor] = useState(false);
  const [settingsTab, setSettingsTab] = useState<
    "models" | "doctor" | "cache" | "mcp" | "sandbox"
  >("models");

  async function runDoctor() {
    if (!coreOnline) return;
    setLoadingDoctor(true);
    try {
      const report = await fetchSystemDoctor();
      setDoctor(report);
    } catch {
      // ignore offline
    } finally {
      setLoadingDoctor(false);
    }
  }

  useEffect(() => {
    if (coreOnline) {
      void runDoctor();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coreOnline]);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const [s, p, m, mcp, caps, cloud, cStats] = await Promise.all([
          fetchSettings(),
          fetchModelPresets(),
          fetchModels(),
          fetchMcpServers(),
          fetchSandboxCapabilities(),
          fetchCloudSandboxSettings(),
          fetchCacheStats(),
        ]);
        if (!active) return;
        setBaseUrl(s.torve_api_base_url || DEFAULT_BASE_URL);
        setApiKey(s.torve_api_key || "");
        setExecutionMode(s.default_execution_mode || "prod_safe");
        const presetVal = (s.default_model_preset || "balanced") as ModelPreset;
        setModelPreset(presetVal);
        setActivePresetTab(presetVal);
        setPresets(p);
        setMaxBudgetStr(
          p.maxBudgetUsd !== undefined ? String(p.maxBudgetUsd) : ""
        );
        setModels(m.models);
        setModelsSource(m.source);
        setMcpServers(mcp);
        setSandboxCaps(caps);
        setCacheStats(cStats);
        if (cloud) {
          setCloudProvider(cloud.provider);
          setCloudUrl(cloud.baseUrl);
          setCloudKey(cloud.apiKey ?? "");
        }
      } catch (err) {
        if (!active) return;
        setError(
          err instanceof Error
            ? err.message
            : "Unable to load settings from Core Engine."
        );
      } finally {
        if (active) setLoading(false);
      }
    }
    if (coreOnline) {
      void load();
    } else {
      setLoading(false);
    }
    return () => {
      active = false;
    };
  }, [coreOnline]);

  async function handleRefreshModels() {
    setLoadingModels(true);
    setError(null);
    try {
      const m = await fetchModels({ refresh: true });
      setModels(m.models);
      setModelsSource(m.source);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to refresh models."
      );
    } finally {
      setLoadingModels(false);
    }
  }

  async function handleTestConnection() {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await testModelConnection({
        baseUrl: baseUrl.trim() || DEFAULT_BASE_URL,
        apiKey: apiKey.trim(),
        modelId: presets?.[activePresetTab]?.browser_fast?.primary,
      });
      setTestResult(res);
    } catch (err) {
      setTestResult({
        ok: false,
        latencyMs: 0,
        modelId: presets?.[activePresetTab]?.browser_fast?.primary ?? "unknown",
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  }

  function updateRoleModel(
    preset: ModelPreset,
    role: ModelRole,
    field: "primary" | "fallback",
    value: string
  ) {
    setPresets((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        [preset]: {
          ...prev[preset],
          [role]: {
            ...prev[preset][role],
            [field]: value,
          },
        },
      };
    });
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSavedAt(null);
    try {
      await saveSettings({
        torve_api_base_url: baseUrl.trim() || DEFAULT_BASE_URL,
        torve_api_key: apiKey.trim(),
        default_execution_mode: executionMode,
        default_model_preset: modelPreset,
      });
      if (presets) {
        const parsedBudget = Number(maxBudgetStr);
        const updatedPresets: ModelPresetsConfig = {
          ...presets,
          maxBudgetUsd:
            maxBudgetStr.trim() && Number.isFinite(parsedBudget) && parsedBudget >= 0
              ? parsedBudget
              : undefined,
        };
        const saved = await saveModelPresets(updatedPresets);
        setPresets(saved);
      }
      await saveMcpServers(mcpServers);
      if (cloudUrl.trim()) {
        const cloudPayload: CloudSandboxSettings = {
          provider: cloudProvider,
          baseUrl: cloudUrl.trim(),
          apiKey: cloudKey.trim() || undefined,
          timeoutSec: 300,
        };
        await saveCloudSandboxSettings(cloudPayload);
      }
      setSavedAt(new Date().toLocaleTimeString());
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to save settings."
      );
    } finally {
      setSaving(false);
    }
  }

  const activeMapping = presets?.[activePresetTab];

  return (
    <div className="max-w-5xl space-y-6">
      <div className="flex items-start justify-between border-b border-[rgba(134,239,172,0.09)] pb-4">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-white">
            Settings
          </h1>
          <p className="mt-1 text-xs text-[#93AB9D]">
            Torve AI API credentials &amp; model routing matrix persisted to{" "}
            <code className="font-mono text-[#a7b1c2]">bun:sqlite</code> via{" "}
            <code className="font-mono text-[#a7b1c2]">{CORE_HTTP_URL}</code>
          </p>
        </div>
        {savedAt && (
          <div className="flex items-center gap-1.5 rounded border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-xs text-emerald-300">
            <CheckCircle2 className="h-3.5 w-3.5" />
            Saved at {savedAt}
          </div>
        )}
      </div>

      {!coreOnline && (
        <div className="flex items-center gap-2.5 rounded border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
          <ServerCrash className="h-4 w-4 shrink-0 text-rose-400" />
          <span>
            Core Engine is offline. Start it with{" "}
            <code className="font-mono text-rose-100">bun run dev:core</code> to
            load and persist settings.
          </span>
        </div>
      )}

      {error && (
        <div className="rounded border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
          {error}
        </div>
      )}

      {/* 5-Tab Settings Sub-Navigation */}
      <div className="flex flex-wrap items-center gap-1 rounded-xl border border-[rgba(134,239,172,0.09)] bg-[#09100C] p-1">
        {(
          [
            { key: "models", label: "Torve API & Models" },
            { key: "doctor", label: "System Doctor" },
            { key: "cache", label: "Action Cache" },
            { key: "mcp", label: "MCP Plugins" },
            { key: "sandbox", label: "Desktop Sandbox" },
          ] as const
        ).map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setSettingsTab(t.key)}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              settingsTab === t.key
                ? "bg-[#14231B] text-[#E7F2EB] ring-1 ring-[rgba(74,222,128,0.22)]"
                : "text-[#93AB9D] hover:text-[#E7F2EB]"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* System Readiness (Doctor) Card */}
      {settingsTab === "doctor" && (
      <section className="animate-fade-in space-y-3 rounded-xl border border-[rgba(134,239,172,0.09)] bg-[#0E1812] p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-xs font-semibold uppercase tracking-wider text-[#E7F2EB]">
              System Readiness (Doctor)
            </h2>
            <p className="mt-0.5 text-[11px] text-[#5A7365]">
              {doctor
                ? `${doctor.checks.filter((c) => c.status === "ok").length}/${doctor.checks.length} checks healthy · ${doctor.platform}/${doctor.arch}`
                : "Verify runtime, browser, Git, sandbox, and Tauri prerequisites."}
            </p>
          </div>
          <button
            type="button"
            disabled={!coreOnline || loadingDoctor}
            onClick={() => void runDoctor()}
            className="inline-flex items-center gap-1.5 rounded border border-[rgba(134,239,172,0.18)] bg-[#14231B] px-2.5 py-1.5 text-[11px] font-medium text-[#E7F2EB] hover:border-emerald-500/50 disabled:opacity-40"
          >
            <RefreshCw className={`h-3 w-3 ${loadingDoctor ? "animate-spin" : ""}`} />
            Re-run Checks
          </button>
        </div>

        {doctor && (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {doctor.checks.map((chk) => (
              <div
                key={chk.id}
                className="rounded border border-[rgba(134,239,172,0.09)] bg-[#080E0B] px-3 py-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-[#E7F2EB]">
                    {chk.label}
                  </span>
                  <span
                    className={`rounded border px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase ${
                      chk.status === "ok"
                        ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                        : chk.status === "warn"
                          ? "border-amber-500/40 bg-amber-500/15 text-amber-300"
                          : "border-rose-500/40 bg-rose-500/15 text-rose-300"
                    }`}
                  >
                    {chk.status}
                  </span>
                </div>
                <div className="mt-1 truncate font-mono text-[10px] text-[#93AB9D]" title={chk.detail}>
                  {chk.detail}
                </div>
                {chk.actionHint && (
                  <div className="mt-1 text-[10px] text-amber-300/80">
                    {chk.actionHint}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
      )}

      <form onSubmit={handleSave} className="space-y-5">
        {/* Torve API Credentials & Model Routing Matrix */}
        {settingsTab === "models" && (
        <div className="animate-fade-in space-y-5">
        <section className="space-y-5 rounded-xl border border-[rgba(134,239,172,0.09)] bg-[#0E1812] p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-[#E7F2EB]">
              Torve AI Connection
            </h2>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleTestConnection()}
                disabled={testing || !coreOnline}
                className="inline-flex items-center gap-1.5 rounded border border-[rgba(134,239,172,0.18)] bg-[#14231B] px-3 py-1.5 text-[11px] font-medium text-[#E7F2EB] transition hover:border-emerald-500/50 hover:text-white disabled:opacity-40"
              >
                {testing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Zap className="h-3.5 w-3.5 text-emerald-400" />
                )}
                Test Connection
              </button>
              <button
                type="button"
                onClick={() => void handleRefreshModels()}
                disabled={loadingModels || !coreOnline}
                className="inline-flex items-center gap-1.5 rounded border border-[rgba(134,239,172,0.18)] bg-[#14231B] px-3 py-1.5 text-[11px] font-medium text-[#E7F2EB] transition hover:border-emerald-500/50 hover:text-white disabled:opacity-40"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${
                    loadingModels ? "animate-spin text-emerald-400" : ""
                  }`}
                />
                Refresh Models ({models.length}
                {modelsSource === "seed" ? " seed" : ""})
              </button>
            </div>
          </div>

          {testResult && (
            <div
              className={`flex items-center justify-between rounded border px-3 py-2 font-mono text-[11px] ${
                testResult.ok
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"
                  : "border-rose-500/30 bg-rose-500/10 text-rose-200"
              }`}
            >
              <div className="flex items-center gap-2">
                {testResult.ok ? (
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                ) : (
                  <XCircle className="h-3.5 w-3.5 text-rose-400" />
                )}
                <span>
                  {testResult.ok
                    ? `PASS · ${testResult.modelId} replied "${testResult.reply ?? "OK"}"`
                    : `FAIL · ${testResult.error ?? "Connection failed"}`}
                </span>
              </div>
              <span className="text-[#93AB9D]">{testResult.latencyMs}ms</span>
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="space-y-1.5">
              <label
                htmlFor="torve-base-url"
                className="block text-[11px] font-medium uppercase tracking-wider text-[#93AB9D]"
              >
                Torve API Base URL
              </label>
              <input
                id="torve-base-url"
                type="url"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder={DEFAULT_BASE_URL}
                disabled={loading}
                className="w-full rounded border border-[rgba(134,239,172,0.14)] bg-[#080E0B] px-3 py-2 font-mono text-xs text-[#E7F2EB] placeholder-[#4a5263] focus:border-emerald-500/60 focus:outline-none disabled:opacity-50"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="torve-api-key"
                className="block text-[11px] font-medium uppercase tracking-wider text-[#93AB9D]"
              >
                Torve API Key
              </label>
              <div className="relative">
                <input
                  id="torve-api-key"
                  type={showKey ? "text" : "password"}
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder="sk-torve-..."
                  autoComplete="off"
                  disabled={loading}
                  className="w-full rounded border border-[rgba(134,239,172,0.14)] bg-[#080E0B] py-2 pr-10 pl-3 font-mono text-xs text-[#E7F2EB] placeholder-[#4a5263] focus:border-emerald-500/60 focus:outline-none disabled:opacity-50"
                />
                <button
                  type="button"
                  onClick={() => setShowKey((prev) => !prev)}
                  aria-label={showKey ? "Hide API key" : "Show API key"}
                  className="absolute inset-y-0 right-0 flex items-center px-3 text-[#5A7365] hover:text-[#E7F2EB]"
                >
                  {showKey ? (
                    <EyeOff className="h-3.5 w-3.5" />
                  ) : (
                    <Eye className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 border-t border-[rgba(134,239,172,0.09)] pt-4 sm:grid-cols-3">
            <div className="space-y-1.5">
              <label
                htmlFor="execution-mode"
                className="block text-[11px] font-medium uppercase tracking-wider text-[#93AB9D]"
              >
                Default Execution Mode
              </label>
              <select
                id="execution-mode"
                value={executionMode}
                onChange={(e) => setExecutionMode(e.target.value)}
                disabled={loading}
                className="w-full rounded border border-[rgba(134,239,172,0.14)] bg-[#080E0B] px-3 py-2 font-mono text-xs text-[#E7F2EB] focus:border-emerald-500/60 focus:outline-none disabled:opacity-50"
              >
                <option value="prod_safe">prod_safe (read-only safe)</option>
                <option value="full">full (staging / full CRUD)</option>
                <option value="override">override (manual confirmation)</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="model-preset"
                className="block text-[11px] font-medium uppercase tracking-wider text-[#93AB9D]"
              >
                Default Model Preset
              </label>
              <select
                id="model-preset"
                value={modelPreset}
                onChange={(e) => {
                  const val = e.target.value as ModelPreset;
                  setModelPreset(val);
                  setActivePresetTab(val);
                }}
                disabled={loading}
                className="w-full rounded border border-[rgba(134,239,172,0.14)] bg-[#080E0B] px-3 py-2 font-mono text-xs text-[#E7F2EB] focus:border-emerald-500/60 focus:outline-none disabled:opacity-50"
              >
                <option value="eco">eco (lowest cost)</option>
                <option value="balanced">balanced (recommended)</option>
                <option value="deep">deep (highest reasoning)</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="max-budget"
                className="block text-[11px] font-medium uppercase tracking-wider text-[#93AB9D]"
              >
                Max Budget per Run ($)
              </label>
              <input
                id="max-budget"
                type="number"
                step="0.10"
                min="0"
                value={maxBudgetStr}
                onChange={(e) => setMaxBudgetStr(e.target.value)}
                placeholder="5.00"
                disabled={loading}
                className="w-full rounded border border-[rgba(134,239,172,0.14)] bg-[#080E0B] px-3 py-2 font-mono text-xs text-[#E7F2EB] focus:border-emerald-500/60 focus:outline-none disabled:opacity-50"
              />
            </div>
          </div>
        </section>

        {/* Model Routing Matrix */}
        <section className="space-y-4 rounded-xl border border-[rgba(134,239,172,0.09)] bg-[#0E1812] p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[rgba(134,239,172,0.09)] pb-3">
            <div>
              <h2 className="text-xs font-semibold uppercase tracking-wider text-[#E7F2EB]">
                Model Routing Matrix
              </h2>
              <p className="mt-0.5 text-[11px] text-[#5A7365]">
                Searchable across all loaded Torve models. Falls back
                automatically if primary fails after retries.
              </p>
            </div>

            <div className="flex items-center rounded border border-[rgba(134,239,172,0.14)] bg-[#080E0B] p-0.5">
              {PRESET_TABS.map((tab) => {
                const active = activePresetTab === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setActivePresetTab(tab.key)}
                    className={`rounded px-3 py-1 text-[11px] font-medium transition ${
                      active
                        ? "bg-[#19202e] text-emerald-300"
                        : "text-[#93AB9D] hover:text-[#E7F2EB]"
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>

          <datalist id="torve-models-datalist">
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </datalist>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[rgba(134,239,172,0.09)] text-[10px] font-semibold uppercase tracking-wider text-[#5A7365]">
                  <th className="py-2 pr-4">Role</th>
                  <th className="py-2 pr-4">Primary Model</th>
                  <th className="py-2">Fallback Model</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[rgba(134,239,172,0.06)]">
                {ROLE_META.map(({ role, label, hint }) => (
                  <tr key={role}>
                    <td className="py-2.5 pr-4 align-middle">
                      <div className="font-medium text-[#E7F2EB]">{label}</div>
                      <div className="text-[10px] text-[#5e687c]">{hint}</div>
                    </td>
                    <td className="py-2.5 pr-4">
                      <input
                        type="text"
                        list="torve-models-datalist"
                        value={activeMapping?.[role]?.primary ?? ""}
                        onChange={(e) =>
                          updateRoleModel(
                            activePresetTab,
                            role,
                            "primary",
                            e.target.value
                          )
                        }
                        placeholder="provider/model-id"
                        disabled={loading || !activeMapping}
                        className="w-full min-w-[210px] rounded border border-[rgba(134,239,172,0.14)] bg-[#080E0B] px-2.5 py-1.5 font-mono text-[11px] text-[#E7F2EB] placeholder-[#4a5263] focus:border-emerald-500/60 focus:outline-none disabled:opacity-50"
                      />
                    </td>
                    <td className="py-2.5">
                      <input
                        type="text"
                        list="torve-models-datalist"
                        value={activeMapping?.[role]?.fallback ?? ""}
                        onChange={(e) =>
                          updateRoleModel(
                            activePresetTab,
                            role,
                            "fallback",
                            e.target.value
                          )
                        }
                        placeholder="provider/model-id"
                        disabled={loading || !activeMapping}
                        className="w-full min-w-[210px] rounded border border-[rgba(134,239,172,0.14)] bg-[#080E0B] px-2.5 py-1.5 font-mono text-[11px] text-[#E7F2EB] placeholder-[#4a5263] focus:border-emerald-500/60 focus:outline-none disabled:opacity-50"
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
        </div>
        )}

        {/* External MCP Plugins (Optional) */}
        {settingsTab === "mcp" && (
        <section className="animate-fade-in space-y-4 rounded-xl border border-[rgba(134,239,172,0.09)] bg-[#0E1812] p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[rgba(134,239,172,0.09)] pb-3">
            <div>
              <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#E7F2EB]">
                <Plug className="h-3.5 w-3.5 text-emerald-400" />
                External MCP Plugins (Optional)
              </h2>
              <p className="mt-0.5 text-[11px] text-[#5A7365]">
                Connect optional stdio or HTTP MCP servers to expose extra tools to QA agents.
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                setMcpServers((prev) => [
                  ...prev,
                  {
                    id: `mcp_${Date.now().toString(36)}`,
                    name: `MCP Server ${prev.length + 1}`,
                    transport: "http",
                    url: "http://127.0.0.1:8080/mcp",
                    enabled: true,
                  },
                ])
              }
              className="inline-flex items-center gap-1 rounded border border-[rgba(134,239,172,0.18)] bg-[#14231B] px-2.5 py-1 text-[11px] text-[#E7F2EB] hover:border-emerald-500/50"
            >
              <Plus className="h-3 w-3" /> Add Server
            </button>
          </div>

          {mcpServers.length === 0 ? (
            <p className="py-2 text-xs text-[#5e687c]">
              No external MCP servers configured.
            </p>
          ) : (
            <div className="space-y-3">
              {mcpServers.map((srv, idx) => {
                const tr = mcpTestResults[srv.id];
                return (
                  <div
                    key={srv.id}
                    className="space-y-2 rounded border border-[rgba(134,239,172,0.12)] bg-[#080E0B] p-3"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="checkbox"
                        checked={srv.enabled}
                        onChange={(e) =>
                          setMcpServers((prev) =>
                            prev.map((s, i) =>
                              i === idx ? { ...s, enabled: e.target.checked } : s
                            )
                          )
                        }
                        className="accent-emerald-500"
                      />
                      <input
                        type="text"
                        value={srv.name}
                        onChange={(e) =>
                          setMcpServers((prev) =>
                            prev.map((s, i) =>
                              i === idx ? { ...s, name: e.target.value } : s
                            )
                          )
                        }
                        className="w-40 rounded border border-[rgba(134,239,172,0.14)] bg-[#0E1812] px-2 py-1 text-xs text-white"
                      />
                      <select
                        value={srv.transport}
                        onChange={(e) =>
                          setMcpServers((prev) =>
                            prev.map((s, i) =>
                              i === idx
                                ? {
                                    ...s,
                                    transport: e.target.value as "stdio" | "http",
                                  }
                                : s
                            )
                          )
                        }
                        className="rounded border border-[rgba(134,239,172,0.14)] bg-[#0E1812] px-2 py-1 font-mono text-[11px] text-[#E7F2EB]"
                      >
                        <option value="http">http</option>
                        <option value="stdio">stdio</option>
                      </select>
                      <input
                        type="text"
                        value={
                          srv.transport === "http"
                            ? srv.url ?? ""
                            : srv.command ?? ""
                        }
                        placeholder={
                          srv.transport === "http"
                            ? "http://127.0.0.1:8080/mcp"
                            : "npx -y @modelcontextprotocol/server-filesystem"
                        }
                        onChange={(e) =>
                          setMcpServers((prev) =>
                            prev.map((s, i) =>
                              i === idx
                                ? srv.transport === "http"
                                  ? { ...s, url: e.target.value }
                                  : { ...s, command: e.target.value }
                                : s
                            )
                          )
                        }
                        className="min-w-[200px] flex-1 rounded border border-[rgba(134,239,172,0.14)] bg-[#0E1812] px-2 py-1 font-mono text-[11px] text-[#E7F2EB]"
                      />
                      <button
                        type="button"
                        disabled={testingMcpId === srv.id || !coreOnline}
                        onClick={async () => {
                          setTestingMcpId(srv.id);
                          try {
                            const res = await testMcpServer(srv);
                            setMcpTestResults((prev) => ({
                              ...prev,
                              [srv.id]: res,
                            }));
                          } finally {
                            setTestingMcpId(null);
                          }
                        }}
                        className="rounded border border-[rgba(134,239,172,0.18)] bg-[#14231B] px-2.5 py-1 text-[11px] text-emerald-300 hover:border-emerald-500/50 disabled:opacity-40"
                      >
                        {testingMcpId === srv.id
                          ? "Testing..."
                          : "Test & List Tools"}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setMcpServers((prev) =>
                            prev.filter((_, i) => i !== idx)
                          )
                        }
                        className="text-[#5e687c] hover:text-rose-400"
                        title="Remove server"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    {tr && (
                      <div
                        className={`rounded border px-2.5 py-1.5 font-mono text-[10px] ${
                          tr.ok
                            ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"
                            : "border-rose-500/30 bg-rose-500/10 text-rose-200"
                        }`}
                      >
                        {tr.ok
                          ? `OK (${tr.latencyMs}ms) · Tools: ${
                              tr.tools.length > 0
                                ? tr.tools.map((t) => t.name).join(", ")
                                : "none"
                            }`
                          : `FAIL (${tr.latencyMs}ms) · ${tr.error ?? "Connection error"}`}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
        )}

        {/* Desktop Sandbox & Fallback (Phase 2) */}
        {settingsTab === "sandbox" && (
        <section className="animate-fade-in space-y-4 rounded-xl border border-[rgba(134,239,172,0.09)] bg-[#0E1812] p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[rgba(134,239,172,0.09)] pb-3">
            <div>
              <h2 className="text-xs font-semibold uppercase tracking-wider text-[#E7F2EB]">
                Desktop Sandbox &amp; Fallback (Phase 2)
              </h2>
              <p className="mt-0.5 text-[11px] text-[#5A7365]">
                Auto-selects Windows Sandbox (.wsb) on Pro/Enterprise, or Cloud Desktop / Docker GUI on Windows Home.
              </p>
            </div>
            <div className="flex items-center gap-2">
              {sandboxCaps && (
                <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                  Recommended: {sandboxCaps.recommended}
                </span>
              )}
              {onStartOsPreview && (
                <button
                  type="button"
                  disabled={!coreOnline}
                  onClick={onStartOsPreview}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[rgba(134,239,172,0.16)] bg-[#14231B] px-2.5 py-1 text-[11px] font-medium text-[#E7F2EB] transition hover:border-[#22C55E]/40 disabled:opacity-40"
                >
                  <Monitor className="h-3.5 w-3.5 text-[#34D399]" />
                  Launch Read-Only Host OS Preview
                </button>
              )}
            </div>
          </div>

          {sandboxCaps && (
            <div className="flex flex-wrap gap-2 font-mono text-[11px]">
              <span
                className={`rounded border px-2 py-1 ${
                  sandboxCaps.windowsSandboxAvailable
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                    : "border-[rgba(134,239,172,0.14)] bg-[#080E0B] text-[#93AB9D]"
                }`}
              >
                Windows Sandbox (.wsb):{" "}
                {sandboxCaps.windowsSandboxAvailable ? "Ready" : "Unavailable"}
              </span>
              <span
                className={`rounded border px-2 py-1 ${
                  sandboxCaps.dockerAvailable
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                    : "border-[rgba(134,239,172,0.14)] bg-[#080E0B] text-[#93AB9D]"
                }`}
              >
                Docker: {sandboxCaps.dockerAvailable ? "Ready" : "Unavailable"}
              </span>
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <select
              value={cloudProvider}
              onChange={(e) =>
                setCloudProvider(
                  e.target.value as "e2b_compatible" | "custom_http"
                )
              }
              className="rounded border border-[rgba(134,239,172,0.14)] bg-[#080E0B] px-3 py-2 font-mono text-xs text-[#E7F2EB]"
            >
              <option value="e2b_compatible">E2B Desktop Compatible</option>
              <option value="custom_http">Custom HTTP Sandbox</option>
            </select>
            <input
              type="url"
              value={cloudUrl}
              onChange={(e) => setCloudUrl(e.target.value)}
              placeholder="https://sandbox.example.com"
              className="rounded border border-[rgba(134,239,172,0.14)] bg-[#080E0B] px-3 py-2 font-mono text-xs text-[#E7F2EB]"
            />
            <input
              type="password"
              value={cloudKey}
              onChange={(e) => setCloudKey(e.target.value)}
              placeholder="Optional Cloud Sandbox API Key"
              className="rounded border border-[rgba(134,239,172,0.14)] bg-[#080E0B] px-3 py-2 font-mono text-xs text-[#E7F2EB]"
            />
          </div>
        </section>
        )}

        {/* Self-Healing Action Cache (Phase 3) */}
        {settingsTab === "cache" && (
        <section className="animate-fade-in space-y-4 rounded-xl border border-[rgba(134,239,172,0.09)] bg-[#0E1812] p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[rgba(134,239,172,0.09)] pb-3">
            <div>
              <h2 className="text-xs font-semibold uppercase tracking-wider text-[#E7F2EB]">
                Self-Healing Action Cache (Phase 3)
              </h2>
              <p className="mt-0.5 text-[11px] text-[#5A7365]">
                Replays unchanged flows at $0 LLM cost and heals refactored selectors heuristically.
              </p>
            </div>
            <button
              type="button"
              disabled={!coreOnline || !cacheStats || cacheStats.totalActions === 0}
              onClick={async () => {
                await clearActionCache();
                setCacheStats(await fetchCacheStats());
              }}
              className="rounded border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-[11px] text-rose-200 hover:bg-rose-500/20 disabled:opacity-40"
            >
              Clear Cache
            </button>
          </div>

          {cacheStats && (
            <>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 font-mono text-xs">
                <div className="rounded bg-[#080E0B] p-2.5">
                  <div className="text-[9px] text-[#5A7365]">CACHED ACTIONS</div>
                  <div className="mt-1 text-base font-bold text-white">
                    {cacheStats.totalActions}
                  </div>
                </div>
                <div className="rounded bg-[#080E0B] p-2.5">
                  <div className="text-[9px] text-[#5A7365]">0-TOKEN HITS</div>
                  <div className="mt-1 text-base font-bold text-emerald-300">
                    {cacheStats.totalHits}
                  </div>
                </div>
                <div className="rounded bg-[#080E0B] p-2.5">
                  <div className="text-[9px] text-[#5A7365]">SELF-HEALED</div>
                  <div className="mt-1 text-base font-bold text-sky-300">
                    {cacheStats.totalHeals}
                  </div>
                </div>
                <div className="rounded bg-[#080E0B] p-2.5">
                  <div className="text-[9px] text-[#5A7365]">EST. TOKENS SAVED</div>
                  <div className="mt-1 text-base font-bold text-amber-300">
                    {cacheStats.estimatedTokensSaved.toLocaleString()}
                  </div>
                </div>
              </div>

              {cacheStats.entries.length > 0 && (
                <div className="max-h-48 overflow-y-auto rounded border border-[#191f2a]">
                  <table className="w-full text-left font-mono text-[10px]">
                    <thead className="bg-[#080E0B] text-[#5A7365]">
                      <tr>
                        <th className="px-2.5 py-1.5">URL Pattern</th>
                        <th className="px-2.5 py-1.5">Intent</th>
                        <th className="px-2.5 py-1.5">Hits / Heals</th>
                        <th className="px-2.5 py-1.5" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[rgba(134,239,172,0.06)]">
                      {cacheStats.entries.slice(0, 30).map((entry) => (
                        <tr key={entry.cacheKey}>
                          <td className="px-2.5 py-1.5 text-[#93AB9D]">
                            {entry.urlPattern}
                          </td>
                          <td className="px-2.5 py-1.5 text-white">
                            {entry.actionIntent}
                          </td>
                          <td className="px-2.5 py-1.5 text-emerald-300">
                            {entry.hitCount} / {entry.healCount}
                          </td>
                          <td className="px-2.5 py-1.5 text-right">
                            <button
                              type="button"
                              onClick={async () => {
                                await deleteCacheEntry(entry.cacheKey);
                                setCacheStats(await fetchCacheStats());
                              }}
                              className="text-[#5e687c] hover:text-rose-400"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </section>
        )}

        {(settingsTab === "models" || settingsTab === "mcp" || settingsTab === "sandbox") && (
        <div className="flex items-center justify-end">
          <button
            type="submit"
            disabled={loading || saving || !coreOnline}
            className="inline-flex items-center gap-2 rounded bg-emerald-600 px-4 py-2 text-xs font-medium text-white transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {saving ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            {saving ? "Saving..." : "Save Settings & Routing"}
          </button>
        </div>
        )}
      </form>
    </div>
  );
}
