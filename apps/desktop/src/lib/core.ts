import { invoke } from "@tauri-apps/api/core";
import type {
  ActionCacheStats,
  AuditConfig,
  CloudSandboxSettings,
  CustomTestCaseInput,
  DiscoveryResult,
  ExportFormat,
  FixHandoffPack,
  HandoffFormat,
  HandoffTargetAgent,
  HealthResponse,
  McpServerConfig,
  ModelPresetsConfig,
  ModelTestResponse,
  ReplayTimeline,
  RunAnalysis,
  RunDiffResult,
  RunRecord,
  SandboxCapabilities,
  SmartRetestPreview,
  SystemDoctorReport,
  SystemInfo,
  TestCasePatch,
  TestCaseRecord,
  TorveModelInfo,
  TraceSummary,
} from "@torve-qa/shared";

export const CORE_HTTP_URL =
  import.meta.env.VITE_CORE_URL ?? "http://127.0.0.1:43110";
export const CORE_WS_URL =
  import.meta.env.VITE_CORE_WS_URL ?? "ws://127.0.0.1:43110/ws";

export async function fetchHealth(): Promise<HealthResponse> {
  const res = await fetch(`${CORE_HTTP_URL}/health`, {
    method: "GET",
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`Health check failed: HTTP ${res.status}`);
  }
  return (await res.json()) as HealthResponse;
}

export async function fetchSettings(): Promise<Record<string, string>> {
  const res = await fetch(`${CORE_HTTP_URL}/api/settings`, {
    method: "GET",
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`Failed to load settings: HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    ok: boolean;
    settings: Record<string, string>;
  };
  return data.settings ?? {};
}

export async function saveSettings(
  updates: Record<string, string>
): Promise<Record<string, string>> {
  const res = await fetch(`${CORE_HTTP_URL}/api/settings`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(updates),
  });
  if (!res.ok) {
    throw new Error(`Failed to save settings: HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    ok: boolean;
    settings: Record<string, string>;
  };
  return data.settings ?? {};
}

export async function fetchModels(options?: {
  refresh?: boolean;
  q?: string;
}): Promise<{
  models: TorveModelInfo[];
  totalCount: number;
  source: "live" | "cache" | "seed";
  fetchedAt: string | null;
}> {
  const params = new URLSearchParams();
  if (options?.refresh) params.set("refresh", "1");
  if (options?.q) params.set("q", options.q);
  const qs = params.toString();
  const res = await fetch(`${CORE_HTTP_URL}/api/models${qs ? `?${qs}` : ""}`, {
    method: "GET",
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`Failed to load models: HTTP ${res.status}`);
  }
  return (await res.json()) as {
    models: TorveModelInfo[];
    totalCount: number;
    source: "live" | "cache" | "seed";
    fetchedAt: string | null;
  };
}

export async function refreshLiveModels(payload: {
  baseUrl?: string;
  apiKey?: string;
}): Promise<{
  models: TorveModelInfo[];
  totalCount: number;
  source: "live";
  fetchedAt: string;
}> {
  const res = await fetch(`${CORE_HTTP_URL}/api/models/refresh`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as {
    ok: boolean;
    models?: TorveModelInfo[];
    totalCount?: number;
    source?: "live";
    fetchedAt?: string;
    error?: string;
  };
  if (!res.ok || !data.ok || !data.models) {
    throw new Error(
      data.error ?? `Failed to refresh models: HTTP ${res.status}`
    );
  }
  return {
    models: data.models,
    totalCount: data.totalCount ?? data.models.length,
    source: "live",
    fetchedAt: data.fetchedAt ?? new Date().toISOString(),
  };
}

export async function fetchModelPresets(): Promise<ModelPresetsConfig> {
  const res = await fetch(`${CORE_HTTP_URL}/api/models/presets`, {
    method: "GET",
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`Failed to load model presets: HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    ok: boolean;
    presets: ModelPresetsConfig;
  };
  return data.presets;
}

export async function saveModelPresets(
  presets: ModelPresetsConfig
): Promise<ModelPresetsConfig> {
  const res = await fetch(`${CORE_HTTP_URL}/api/models/presets`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(presets),
  });
  if (!res.ok) {
    throw new Error(`Failed to save model presets: HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    ok: boolean;
    presets: ModelPresetsConfig;
  };
  return data.presets;
}

export async function testModelConnection(payload: {
  baseUrl?: string;
  apiKey?: string;
  modelId?: string;
}): Promise<ModelTestResponse> {
  const res = await fetch(`${CORE_HTTP_URL}/api/models/test`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return (await res.json()) as ModelTestResponse;
}

export async function runProjectDiscovery(payload: {
  repoPath?: string;
  targetUrl?: string;
  dbUrl?: string;
  prdText?: string;
  prdFilePath?: string;
  targetType?: AuditConfig["targetType"];
  skipCache?: boolean;
}): Promise<DiscoveryResult> {
  const res = await fetch(`${CORE_HTTP_URL}/api/runs/discover`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as {
    ok: boolean;
    discovery?: DiscoveryResult;
    error?: string;
  };
  if (!res.ok || !data.discovery) {
    throw new Error(data.error ?? `Discovery failed: HTTP ${res.status}`);
  }
  return data.discovery;
}

export async function generateRunPlan(payload: {
  config: AuditConfig;
  discovery?: DiscoveryResult;
  dryRunTemplate?: boolean;
}): Promise<{
  run: RunRecord;
  discovery: DiscoveryResult;
  testCases: TestCaseRecord[];
  warnings: string[];
  brokenCycles: number;
}> {
  const res = await fetch(`${CORE_HTTP_URL}/api/runs/plan`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as {
    ok: boolean;
    run?: RunRecord;
    discovery?: DiscoveryResult;
    testCases?: TestCaseRecord[];
    warnings?: string[];
    brokenCycles?: number;
    error?: string;
    needsApiKey?: boolean;
    requiresConfirmation?: boolean;
  };
  if (!res.ok || !data.run || !data.testCases || !data.discovery) {
    const err = new Error(
      data.error ?? `Plan generation failed: HTTP ${res.status}`
    ) as Error & { needsApiKey?: boolean; requiresConfirmation?: boolean };
    err.needsApiKey = data.needsApiKey;
    err.requiresConfirmation = data.requiresConfirmation;
    throw err;
  }
  return {
    run: data.run,
    discovery: data.discovery,
    testCases: data.testCases,
    warnings: data.warnings ?? [],
    brokenCycles: data.brokenCycles ?? 0,
  };
}

export async function fetchRuns(limit = 30): Promise<RunRecord[]> {
  const res = await fetch(`${CORE_HTTP_URL}/api/runs?limit=${limit}`, {
    method: "GET",
    headers: { Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`Failed to list runs: HTTP ${res.status}`);
  const data = (await res.json()) as { ok: boolean; runs: RunRecord[] };
  return data.runs ?? [];
}

export async function fetchRunDetail(runId: string): Promise<{
  run: RunRecord;
  testCases: TestCaseRecord[];
  evidenceCount: number;
}> {
  const res = await fetch(
    `${CORE_HTTP_URL}/api/runs/${encodeURIComponent(runId)}`,
    { method: "GET", headers: { Accept: "application/json" } }
  );
  if (!res.ok) throw new Error(`Failed to load run: HTTP ${res.status}`);
  return (await res.json()) as {
    run: RunRecord;
    testCases: TestCaseRecord[];
    evidenceCount: number;
  };
}

export async function addCustomTestCase(
  runId: string,
  payload: CustomTestCaseInput
): Promise<TestCaseRecord> {
  const res = await fetch(
    `${CORE_HTTP_URL}/api/runs/${encodeURIComponent(runId)}/test-cases`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
  const data = (await res.json()) as {
    ok: boolean;
    testCase?: TestCaseRecord;
    error?: string;
  };
  if (!res.ok || !data.testCase) {
    throw new Error(data.error ?? `Failed to add test case: HTTP ${res.status}`);
  }
  return data.testCase;
}

export async function patchTestCase(
  runId: string,
  tcId: string,
  patch: TestCasePatch
): Promise<TestCaseRecord> {
  const res = await fetch(
    `${CORE_HTTP_URL}/api/runs/${encodeURIComponent(runId)}/test-cases/${encodeURIComponent(tcId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    }
  );
  const data = (await res.json()) as {
    ok: boolean;
    testCase?: TestCaseRecord;
    error?: string;
  };
  if (!res.ok || !data.testCase) {
    throw new Error(data.error ?? `Failed to update test case: HTTP ${res.status}`);
  }
  return data.testCase;
}

export async function deleteTestCase(
  runId: string,
  tcId: string
): Promise<void> {
  const res = await fetch(
    `${CORE_HTTP_URL}/api/runs/${encodeURIComponent(runId)}/test-cases/${encodeURIComponent(tcId)}`,
    { method: "DELETE" }
  );
  if (!res.ok) {
    throw new Error(`Failed to delete test case: HTTP ${res.status}`);
  }
}

export async function startDemoSwarm(options: {
  count?: number;
  targetUrl?: string;
} = {}): Promise<{ runId: string; sessionCount: number }> {
  const res = await fetch(`${CORE_HTTP_URL}/api/browser/demo/start`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(options),
  });
  const data = (await res.json()) as {
    ok: boolean;
    runId?: string;
    sessionCount?: number;
    error?: string;
  };
  if (!res.ok || !data.runId) {
    throw new Error(data.error ?? `Failed to start demo swarm: HTTP ${res.status}`);
  }
  return { runId: data.runId, sessionCount: data.sessionCount ?? 6 };
}

export async function stopDemoSwarm(): Promise<void> {
  await fetch(`${CORE_HTTP_URL}/api/browser/demo/stop`, { method: "POST" });
}

export async function pauseRun(runId: string): Promise<void> {
  await fetch(`${CORE_HTTP_URL}/api/runs/${encodeURIComponent(runId)}/pause`, {
    method: "POST",
  });
}

export async function resumeRun(runId: string): Promise<void> {
  await fetch(`${CORE_HTTP_URL}/api/runs/${encodeURIComponent(runId)}/resume`, {
    method: "POST",
  });
}

export async function abortRun(runId: string): Promise<void> {
  await fetch(`${CORE_HTTP_URL}/api/runs/${encodeURIComponent(runId)}/abort`, {
    method: "POST",
  });
}

export async function setBrowserFocusHttp(sessionId: string | null): Promise<void> {
  await fetch(`${CORE_HTTP_URL}/api/browser/focus`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId }),
  });
}

export async function startRun(runId: string): Promise<{ runId: string; status: string }> {
  const res = await fetch(`${CORE_HTTP_URL}/api/runs/${encodeURIComponent(runId)}/start`, {
    method: "POST",
  });
  const data = (await res.json()) as {
    ok: boolean;
    runId?: string;
    status?: string;
    error?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.error ?? `Failed to start run: HTTP ${res.status}`);
  }
  return { runId: data.runId ?? runId, status: data.status ?? "running" };
}

export async function getRunEvidence(runId: string): Promise<Array<{
  id: string;
  run_id: string;
  test_case_id: string | null;
  type: string;
  file_path: string;
  metadata_json: string | null;
  created_at: string;
}>> {
  const res = await fetch(
    `${CORE_HTTP_URL}/api/runs/${encodeURIComponent(runId)}/evidence`,
    { headers: { Accept: "application/json" } }
  );
  if (!res.ok) throw new Error(`Failed to load evidence: HTTP ${res.status}`);
  const data = (await res.json()) as { ok: boolean; evidence: any[] };
  return data.evidence ?? [];
}

export function getEvidenceFileUrl(evidenceId: string): string {
  return `${CORE_HTTP_URL}/api/evidence/${encodeURIComponent(evidenceId)}/file`;
}

export async function fetchMcpServers(): Promise<McpServerConfig[]> {
  const res = await fetch(`${CORE_HTTP_URL}/api/mcp/servers`, {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`Failed to load MCP servers: HTTP ${res.status}`);
  const data = (await res.json()) as { ok: boolean; servers: McpServerConfig[] };
  return data.servers ?? [];
}

export async function saveMcpServers(
  servers: McpServerConfig[]
): Promise<McpServerConfig[]> {
  const res = await fetch(`${CORE_HTTP_URL}/api/mcp/servers`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ servers }),
  });
  if (!res.ok) throw new Error(`Failed to save MCP servers: HTTP ${res.status}`);
  const data = (await res.json()) as { ok: boolean; servers: McpServerConfig[] };
  return data.servers ?? [];
}

export async function testMcpServer(server: McpServerConfig): Promise<{
  ok: boolean;
  serverId: string;
  tools: Array<{ name: string; description: string }>;
  latencyMs: number;
  error?: string;
}> {
  const res = await fetch(`${CORE_HTTP_URL}/api/mcp/servers/test`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(server),
  });
  return (await res.json()) as {
    ok: boolean;
    serverId: string;
    tools: Array<{ name: string; description: string }>;
    latencyMs: number;
    error?: string;
  };
}

export async function getRunAnalysis(runId: string): Promise<{
  run: RunRecord;
  analysis: RunAnalysis;
  testCases: TestCaseRecord[];
  evidence: Array<{
    id: string;
    run_id: string;
    test_case_id: string | null;
    type: string;
    file_path: string;
    metadata_json: string | null;
    created_at: string;
  }>;
}> {
  const res = await fetch(
    `${CORE_HTTP_URL}/api/runs/${encodeURIComponent(runId)}/analysis`,
    { headers: { Accept: "application/json" } }
  );
  if (!res.ok) throw new Error(`Failed to load analysis: HTTP ${res.status}`);
  return (await res.json()) as {
    run: RunRecord;
    analysis: RunAnalysis;
    testCases: TestCaseRecord[];
    evidence: any[];
  };
}

export async function rescoreRun(runId: string): Promise<RunAnalysis> {
  const res = await fetch(
    `${CORE_HTTP_URL}/api/runs/${encodeURIComponent(runId)}/rescore`,
    { method: "POST" }
  );
  if (!res.ok) throw new Error(`Failed to rescore run: HTTP ${res.status}`);
  const data = (await res.json()) as { ok: boolean; analysis: RunAnalysis };
  return data.analysis;
}

export async function fetchRunReplay(runId: string): Promise<ReplayTimeline> {
  const res = await fetch(
    `${CORE_HTTP_URL}/api/runs/${encodeURIComponent(runId)}/replay`,
    { headers: { Accept: "application/json" } }
  );
  if (!res.ok) throw new Error(`Failed to load replay: HTTP ${res.status}`);
  const data = (await res.json()) as { ok: boolean; replay: ReplayTimeline };
  return data.replay;
}

export function getExportDownloadUrl(runId: string, format: ExportFormat): string {
  return `${CORE_HTTP_URL}/api/runs/${encodeURIComponent(runId)}/export?format=${format}`;
}

export async function startOsPreview(windowTitle?: string): Promise<{
  ok: boolean;
  sessionId: string;
  driver: string;
}> {
  const res = await fetch(`${CORE_HTTP_URL}/api/os/preview/start`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ windowTitle }),
  });
  return (await res.json()) as {
    ok: boolean;
    sessionId: string;
    driver: string;
  };
}

export async function stopOsPreview(): Promise<void> {
  await fetch(`${CORE_HTTP_URL}/api/os/preview/stop`, { method: "POST" });
}

export async function fetchSandboxCapabilities(): Promise<SandboxCapabilities> {
  const res = await fetch(`${CORE_HTTP_URL}/api/os/sandbox/capabilities`, {
    headers: { Accept: "application/json" },
  });
  const data = (await res.json()) as {
    ok: boolean;
    capabilities: SandboxCapabilities;
  };
  return data.capabilities;
}

export async function fetchCloudSandboxSettings(): Promise<CloudSandboxSettings | null> {
  const res = await fetch(`${CORE_HTTP_URL}/api/os/sandbox/cloud-settings`, {
    headers: { Accept: "application/json" },
  });
  const data = (await res.json()) as {
    ok: boolean;
    settings: CloudSandboxSettings | null;
  };
  return data.settings ?? null;
}

export async function saveCloudSandboxSettings(
  settings: CloudSandboxSettings
): Promise<CloudSandboxSettings> {
  const res = await fetch(`${CORE_HTTP_URL}/api/os/sandbox/cloud-settings`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(settings),
  });
  const data = (await res.json()) as {
    ok: boolean;
    settings: CloudSandboxSettings;
  };
  return data.settings;
}

export async function fetchCacheStats(): Promise<ActionCacheStats> {
  const res = await fetch(`${CORE_HTTP_URL}/api/cache/stats`, {
    headers: { Accept: "application/json" },
  });
  const data = (await res.json()) as { ok: boolean; stats: ActionCacheStats };
  return data.stats;
}

export async function clearActionCache(): Promise<void> {
  await fetch(`${CORE_HTTP_URL}/api/cache`, { method: "DELETE" });
}

export async function deleteCacheEntry(cacheKey: string): Promise<void> {
  await fetch(`${CORE_HTTP_URL}/api/cache/${encodeURIComponent(cacheKey)}`, {
    method: "DELETE",
  });
}

export async function fetchTraceSummary(
  evidenceId: string
): Promise<TraceSummary> {
  const res = await fetch(
    `${CORE_HTTP_URL}/api/evidence/${encodeURIComponent(evidenceId)}/trace-summary`,
    { headers: { Accept: "application/json" } }
  );
  const data = (await res.json()) as { ok: boolean; summary: TraceSummary };
  return data.summary;
}

export async function previewSmartRetest(
  runId: string,
  opts?: { baseRef?: string; includeUncommitted?: boolean }
): Promise<SmartRetestPreview> {
  const res = await fetch(
    `${CORE_HTTP_URL}/api/runs/${encodeURIComponent(runId)}/smart-retest/preview`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(opts ?? {}),
    }
  );
  const data = (await res.json()) as {
    ok: boolean;
    preview?: SmartRetestPreview;
    error?: string;
  };
  if (!res.ok || !data.preview) {
    throw new Error(
      data.error ?? `Failed to preview smart retest: HTTP ${res.status}`
    );
  }
  return data.preview;
}

export async function createSmartRetest(
  runId: string,
  opts?: {
    baseRef?: string;
    includeUncommitted?: boolean;
    selectedCodes?: string[];
    autoStart?: boolean;
  }
): Promise<{
  run: RunRecord;
  testCases: TestCaseRecord[];
  preview: SmartRetestPreview;
  started: boolean;
}> {
  const res = await fetch(
    `${CORE_HTTP_URL}/api/runs/${encodeURIComponent(runId)}/smart-retest/create`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(opts ?? {}),
    }
  );
  const data = (await res.json()) as {
    ok: boolean;
    run?: RunRecord;
    testCases?: TestCaseRecord[];
    preview?: SmartRetestPreview;
    started?: boolean;
    error?: string;
  };
  if (!res.ok || !data.run || !data.testCases || !data.preview) {
    throw new Error(
      data.error ?? `Failed to create smart retest: HTTP ${res.status}`
    );
  }
  return {
    run: data.run,
    testCases: data.testCases,
    preview: data.preview,
    started: Boolean(data.started),
  };
}

export async function compareRuns(
  baseRunId: string,
  targetRunId: string
): Promise<RunDiffResult> {
  const params = new URLSearchParams({
    base: baseRunId,
    target: targetRunId,
  });
  const res = await fetch(`${CORE_HTTP_URL}/api/runs/compare?${params}`, {
    headers: { Accept: "application/json" },
  });
  const data = (await res.json()) as {
    ok: boolean;
    diff?: RunDiffResult;
    error?: string;
  };
  if (!res.ok || !data.diff) {
    throw new Error(
      data.error ?? `Failed to compare runs: HTTP ${res.status}`
    );
  }
  return data.diff;
}

export async function fetchFixHandoff(
  runId: string,
  opts?: {
    format?: HandoffFormat;
    targetAgent?: HandoffTargetAgent;
    priorities?: Array<"P0" | "P1" | "P2">;
  }
): Promise<FixHandoffPack> {
  const params = new URLSearchParams();
  params.set("format", opts?.format ?? "prompt");
  params.set("target", opts?.targetAgent ?? "generic");
  params.set("priorities", (opts?.priorities ?? ["P0", "P1", "P2"]).join(","));
  const res = await fetch(
    `${CORE_HTTP_URL}/api/runs/${encodeURIComponent(runId)}/handoff?${params}`,
    { headers: { Accept: "application/json" } }
  );
  const data = (await res.json()) as {
    ok: boolean;
    pack?: FixHandoffPack;
    error?: string;
  };
  if (!res.ok || !data.pack) {
    throw new Error(
      data.error ?? `Failed to generate fix handoff: HTTP ${res.status}`
    );
  }
  return data.pack;
}

export async function saveFixHandoff(
  runId: string,
  opts: {
    format: HandoffFormat;
    targetAgent: HandoffTargetAgent;
    priorities: Array<"P0" | "P1" | "P2">;
    destination: "exports" | "repo";
  }
): Promise<{ filePath: string; bytes: number }> {
  const res = await fetch(
    `${CORE_HTTP_URL}/api/runs/${encodeURIComponent(runId)}/handoff/save`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(opts),
    }
  );
  const data = (await res.json()) as {
    ok: boolean;
    filePath?: string;
    bytes?: number;
    error?: string;
  };
  if (!res.ok || !data.filePath) {
    throw new Error(
      data.error ?? `Failed to save fix handoff: HTTP ${res.status}`
    );
  }
  return { filePath: data.filePath, bytes: data.bytes ?? 0 };
}

export async function fetchSystemDoctor(): Promise<SystemDoctorReport> {
  const res = await fetch(`${CORE_HTTP_URL}/api/system/doctor`, {
    headers: { Accept: "application/json" },
  });
  const data = (await res.json()) as {
    ok: boolean;
    report?: SystemDoctorReport;
    error?: string;
  };
  if (!res.ok || !data.report) {
    throw new Error(
      data.error ?? `Failed to run system doctor: HTTP ${res.status}`
    );
  }
  return data.report;
}

export async function getSystemInfo(): Promise<SystemInfo | null> {
  const isTauri =
    typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
  if (!isTauri) {
    return null;
  }
  try {
    return await invoke<SystemInfo>("get_system_info");
  } catch {
    return null;
  }
}

export function formatRamGb(totalRamMb: number): string {
  return `${(totalRamMb / 1024).toFixed(1)} GB`;
}
