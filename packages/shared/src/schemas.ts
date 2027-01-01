import { z } from "zod";

export const ExecutionModeSchema = z.enum(["full", "prod_safe", "override"]);
export type ExecutionMode = z.infer<typeof ExecutionModeSchema>;

export const ModelPresetSchema = z.enum(["eco", "balanced", "deep"]);
export type ModelPreset = z.infer<typeof ModelPresetSchema>;

export const TargetTypeSchema = z.enum([
  "web",
  "api",
  "extension",
  "cli",
  "desktop",
]);
export type TargetType = z.infer<typeof TargetTypeSchema>;

export const RunStatusSchema = z.enum([
  "idle",
  "discovering",
  "planning",
  "running",
  "verifying",
  "completed",
  "aborted",
  "failed",
]);
export type RunStatus = z.infer<typeof RunStatusSchema>;

export const RunControlStateSchema = z.enum([
  "running",
  "paused",
  "aborted",
  "idle",
]);
export type RunControlState = z.infer<typeof RunControlStateSchema>;

export const TestCaseStatusSchema = z.enum([
  "pending",
  "running",
  "pass",
  "partial",
  "fail",
  "blocked",
]);
export type TestCaseStatus = z.infer<typeof TestCaseStatusSchema>;

export const SeveritySchema = z.enum(["critical", "high", "medium", "low"]);
export type Severity = z.infer<typeof SeveritySchema>;

export const ReleaseGateSchema = z.enum(["READY", "NEEDS_FIXES", "BLOCKED"]);
export type ReleaseGate = z.infer<typeof ReleaseGateSchema>;

export const SettingEntrySchema = z.object({
  key: z.string().min(1),
  value: z.string(),
  updated_at: z.string(),
});
export type SettingEntry = z.infer<typeof SettingEntrySchema>;

export const SettingsUpdateSchema = z.record(z.string(), z.string());
export type SettingsUpdate = z.infer<typeof SettingsUpdateSchema>;

export const RunRecordSchema = z.object({
  id: z.string(),
  project_name: z.string(),
  target_type: TargetTypeSchema,
  target_url: z.string().nullable(),
  repo_path: z.string().nullable(),
  execution_mode: ExecutionModeSchema,
  model_preset: ModelPresetSchema,
  status: RunStatusSchema,
  score: z.number().int().nullable(),
  release_gate: ReleaseGateSchema.nullable(),
  total_cost_usd: z.number(),
  config_json: z.string().nullable(),
  started_at: z.string(),
  finished_at: z.string().nullable(),
  parent_run_id: z.string().nullable().optional(),
  git_commit: z.string().nullable().optional(),
  git_branch: z.string().nullable().optional(),
  is_smart_retest: z.number().int().optional(),
});
export type RunRecord = z.infer<typeof RunRecordSchema>;

export const TestCaseRecordSchema = z.object({
  id: z.string(),
  run_id: z.string(),
  code: z.string(),
  category: z.string(),
  title: z.string(),
  agent_type: z.string(),
  priority: z.string(),
  steps_json: z.string(),
  expected: z.string(),
  actual: z.string().nullable(),
  status: TestCaseStatusSchema,
  severity: SeveritySchema.nullable(),
  duration_ms: z.number().int().nullable(),
  depends_on_json: z.string().optional(),
  requirement_ids_json: z.string().optional(),
  requires_destructive: z.number().int().optional(),
  target_route: z.string().nullable().optional(),
  is_flaky: z.number().int().optional(),
  retry_count: z.number().int().optional(),
  verified_fail: z.number().int().optional(),
  cache_hit: z.number().int().optional(),
  healed_count: z.number().int().optional(),
});
export type TestCaseRecord = z.infer<typeof TestCaseRecordSchema>;

export const BrowserHealthSchema = z.object({
  ready: z.boolean(),
  engine: z.literal("patchright"),
  executableSource: z.string(),
});
export type BrowserHealth = z.infer<typeof BrowserHealthSchema>;

export const HealthResponseSchema = z.object({
  ok: z.boolean(),
  version: z.string(),
  sqlite: z.enum(["connected", "disconnected"]),
  uptimeMs: z.number(),
  activeRunId: z.string().nullable(),
  browser: BrowserHealthSchema.optional(),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

export const SystemInfoSchema = z.object({
  os: z.string(),
  osVersion: z.string(),
  cpuCount: z.number().int().positive(),
  totalRamMb: z.number().int().positive(),
  recommendedParallelBrowsers: z.number().int().positive(),
});
export type SystemInfo = z.infer<typeof SystemInfoSchema>;

// === Step 2: Torve Model Router & Usage Schemas ===

export const ModelRoleSchema = z.enum([
  "orchestrator",
  "browser_fast",
  "vision",
  "api_db",
  "code_audit",
]);
export type ModelRole = z.infer<typeof ModelRoleSchema>;

export const MODEL_ROLES: ModelRole[] = [
  "orchestrator",
  "browser_fast",
  "vision",
  "api_db",
  "code_audit",
];

export const TorveModelPricingSchema = z.object({
  promptPer1M: z.number().nonnegative(),
  completionPer1M: z.number().nonnegative(),
});
export type TorveModelPricing = z.infer<typeof TorveModelPricingSchema>;

export const TorveModelInfoSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  provider: z.string().optional(),
  contextLength: z.number().int().positive().optional(),
  pricing: TorveModelPricingSchema.optional(),
  supportsVision: z.boolean().optional(),
  supportsTools: z.boolean().optional(),
  isDeal: z.boolean().optional(),
});
export type TorveModelInfo = z.infer<typeof TorveModelInfoSchema>;

export const RoleModelMappingSchema = z.object({
  primary: z.string().min(1),
  fallback: z.string().min(1),
});
export type RoleModelMapping = z.infer<typeof RoleModelMappingSchema>;

export const RolePresetMapSchema = z.object({
  orchestrator: RoleModelMappingSchema,
  browser_fast: RoleModelMappingSchema,
  vision: RoleModelMappingSchema,
  api_db: RoleModelMappingSchema,
  code_audit: RoleModelMappingSchema,
});
export type RolePresetMap = z.infer<typeof RolePresetMapSchema>;

export const ModelPresetsConfigSchema = z.object({
  eco: RolePresetMapSchema,
  balanced: RolePresetMapSchema,
  deep: RolePresetMapSchema,
  maxBudgetUsd: z.number().nonnegative().optional(),
});
export type ModelPresetsConfig = z.infer<typeof ModelPresetsConfigSchema>;

export const UsageMetricsSchema = z.object({
  promptTokens: z.number().int().nonnegative(),
  completionTokens: z.number().int().nonnegative(),
  cachedTokens: z.number().int().nonnegative(),
  totalTokens: z.number().int().nonnegative(),
  costUsd: z.number().nonnegative(),
  modelId: z.string(),
  role: ModelRoleSchema,
  latencyMs: z.number().nonnegative(),
});
export type UsageMetrics = z.infer<typeof UsageMetricsSchema>;

export const ModelTestRequestSchema = z.object({
  modelId: z.string().optional(),
  baseUrl: z.string().optional(),
  apiKey: z.string().optional(),
});
export type ModelTestRequest = z.infer<typeof ModelTestRequestSchema>;

export const ModelTestResponseSchema = z.object({
  ok: z.boolean(),
  latencyMs: z.number().nonnegative(),
  modelId: z.string(),
  reply: z.string().optional(),
  error: z.string().optional(),
});
export type ModelTestResponse = z.infer<typeof ModelTestResponseSchema>;

// === Step 3: Discovery, Mode Policy & Master Test Plan Schemas ===

export const AgentTypeSchema = z.enum([
  "requirements_auditor",
  "browser_functional",
  "ui_inspector",
  "api_fuzzer",
  "db_rls",
  "security_hygiene",
  "extension_runner",
  "cli_runner",
  "os_desktop",
]);
export type AgentType = z.infer<typeof AgentTypeSchema>;

export const TestCategorySchema = z.enum([
  "requirement",
  "functional",
  "negative",
  "edge",
  "ui",
  "api",
  "db_rls",
  "security",
]);
export type TestCategory = z.infer<typeof TestCategorySchema>;

export const TestPrioritySchema = z.enum(["p0", "p1", "p2"]);
export type TestPriority = z.infer<typeof TestPrioritySchema>;

export const TestCredentialSchema = z.object({
  role: z.string().min(1),
  email: z.string().optional(),
  username: z.string().optional(),
  password: z.string().optional(),
  token: z.string().optional(),
});
export type TestCredential = z.infer<typeof TestCredentialSchema>;

export const AuditConfigSchema = z.object({
  projectName: z.string().min(1),
  targetType: TargetTypeSchema,
  targetUrl: z.string().optional(),
  repoPath: z.string().optional(),
  prdText: z.string().optional(),
  prdFilePath: z.string().optional(),
  dbUrl: z.string().optional(),
  executionMode: ExecutionModeSchema,
  allowLiveFullTest: z.boolean().optional(),
  modelPreset: ModelPresetSchema,
  maxParallelAgents: z.number().int().min(1).max(12).default(8),
  credentials: z.array(TestCredentialSchema).default([]),
  customHeaders: z.record(z.string(), z.string()).optional(),
  extensionPath: z.string().optional(),
  cliCommand: z.string().optional(),
  installerPath: z.string().optional(),
  sandboxKind: z
    .enum([
      "auto",
      "windows_sandbox",
      "cloud_desktop",
      "docker_gui",
      "host_readonly",
    ])
    .optional(),
  silentInstallArgs: z.string().optional(),
  uninstallCommand: z.string().optional(),
  expectedAppProcess: z.string().optional(),
  expectedWindowTitle: z.string().optional(),
  enableActionCache: z.boolean().optional(),
  traceRecordingMode: z.enum(["always", "on_failure", "off"]).optional(),
});
export type AuditConfig = z.infer<typeof AuditConfigSchema>;

export const DiscoveredRouteSchema = z.object({
  path: z.string(),
  method: z.string().optional(),
  source: z.enum(["repo", "probe", "openapi"]),
  filePath: z.string().optional(),
});
export type DiscoveredRoute = z.infer<typeof DiscoveredRouteSchema>;

export const DiscoveredTableSchema = z.object({
  name: z.string(),
  columns: z.array(z.string()),
  hasRlsHint: z.boolean(),
  sourceFile: z.string(),
});
export type DiscoveredTable = z.infer<typeof DiscoveredTableSchema>;

export const RequirementItemSchema = z.object({
  id: z.string(),
  text: z.string(),
});
export type RequirementItem = z.infer<typeof RequirementItemSchema>;

export const UrlProbeResultSchema = z.object({
  reachable: z.boolean(),
  status: z.number().int().optional(),
  title: z.string().optional(),
  finalUrl: z.string().optional(),
  serverHeader: z.string().optional(),
  authRedirectHint: z.boolean().optional(),
  error: z.string().optional(),
});
export type UrlProbeResult = z.infer<typeof UrlProbeResultSchema>;

export const ProductionRiskSchema = z.object({
  isLikelyProd: z.boolean(),
  reasons: z.array(z.string()),
});
export type ProductionRisk = z.infer<typeof ProductionRiskSchema>;

export const DiscoveryResultSchema = z.object({
  fingerprintHash: z.string(),
  cached: z.boolean(),
  stacks: z.array(z.string()),
  detectedTargetType: TargetTypeSchema,
  routes: z.array(DiscoveredRouteSchema),
  apiEndpoints: z.array(DiscoveredRouteSchema),
  dbTables: z.array(DiscoveredTableSchema),
  requirements: z.array(RequirementItemSchema),
  urlProbe: UrlProbeResultSchema.optional(),
  prodRisk: ProductionRiskSchema,
  summary: z.string(),
});
export type DiscoveryResult = z.infer<typeof DiscoveryResultSchema>;

export const PlannedTestCaseSchema = z.object({
  code: z.string().min(1),
  requirementIds: z.array(z.string()).default([]),
  category: TestCategorySchema,
  title: z.string().min(1),
  agentType: AgentTypeSchema,
  priority: TestPrioritySchema,
  dependsOn: z.array(z.string()).default([]),
  steps: z.array(z.string()).min(1),
  expected: z.string().min(1),
  requiresDestructive: z.boolean().default(false),
  targetRoute: z.string().optional(),
});
export type PlannedTestCase = z.infer<typeof PlannedTestCaseSchema>;

export const MasterTestPlanSchema = z.object({
  summary: z.string(),
  estimatedAgents: z.number().int().positive(),
  requirements: z.array(RequirementItemSchema),
  testCases: z.array(PlannedTestCaseSchema),
});
export type MasterTestPlan = z.infer<typeof MasterTestPlanSchema>;

export const CustomTestCaseInputSchema = z.object({
  code: z.string().min(1).optional(),
  category: TestCategorySchema,
  title: z.string().min(1),
  agentType: AgentTypeSchema,
  priority: TestPrioritySchema.default("p1"),
  dependsOn: z.array(z.string()).default([]),
  requirementIds: z.array(z.string()).default([]),
  steps: z.array(z.string()).min(1),
  expected: z.string().min(1),
  requiresDestructive: z.boolean().default(false),
  targetRoute: z.string().optional(),
});
export type CustomTestCaseInput = z.infer<typeof CustomTestCaseInputSchema>;

export const TestCasePatchSchema = z.object({
  title: z.string().min(1).optional(),
  steps: z.array(z.string()).optional(),
  expected: z.string().min(1).optional(),
  priority: TestPrioritySchema.optional(),
  status: TestCaseStatusSchema.optional(),
  category: TestCategorySchema.optional(),
  agentType: AgentTypeSchema.optional(),
  targetRoute: z.string().nullable().optional(),
  requiresDestructive: z.boolean().optional(),
});
export type TestCasePatch = z.infer<typeof TestCasePatchSchema>;

// === Step 4: Hybrid Browser Pool Schemas ===

export const BrowserSessionInfoSchema = z.object({
  sessionId: z.string(),
  runId: z.string(),
  agentId: z.string(),
  agentName: z.string(),
  color: z.string(),
  url: z.string(),
  statusText: z.string(),
  viewport: z.object({
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  }),
  mode: z.enum(["grid", "focus"]),
  consoleErrorCount: z.number().int().nonnegative(),
  networkErrorCount: z.number().int().nonnegative(),
  sessionKind: z.enum(["browser", "extension", "os_desktop"]).optional(),
});
export type BrowserSessionInfo = z.infer<typeof BrowserSessionInfoSchema>;

// === Step 7: Optional External MCP Server Schema ===

export const McpServerConfigSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  transport: z.enum(["stdio", "http"]),
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  url: z.string().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  enabled: z.boolean().default(true),
});
export type McpServerConfig = z.infer<typeof McpServerConfigSchema>;

// === Step 8: Deterministic Scoring, Traceability & Root-Cause Analysis ===

export const ScoreBucketKeySchema = z.enum([
  "requirement",
  "functional",
  "db_rls",
  "security",
  "stability",
  "ui",
]);
export type ScoreBucketKey = z.infer<typeof ScoreBucketKeySchema>;

export const CategoryScoreSchema = z.object({
  key: ScoreBucketKeySchema,
  label: z.string(),
  baseWeight: z.number(),
  effectiveWeight: z.number(),
  earnedPoints: z.number(),
  totalCases: z.number().int().nonnegative(),
  passed: z.number().int().nonnegative(),
  partial: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  blocked: z.number().int().nonnegative(),
  flakyCount: z.number().int().nonnegative(),
  applicable: z.boolean(),
});
export type CategoryScore = z.infer<typeof CategoryScoreSchema>;

export const CriticalBlockerSchema = z.object({
  testCaseId: z.string(),
  code: z.string(),
  title: z.string(),
  category: z.string(),
  actual: z.string(),
});
export type CriticalBlocker = z.infer<typeof CriticalBlockerSchema>;

export const ScoreBreakdownSchema = z.object({
  rawScore: z.number(),
  finalScore: z.number().int().min(0).max(100),
  cappedByBlocker: z.boolean(),
  releaseGate: ReleaseGateSchema,
  criticalBlockers: z.array(CriticalBlockerSchema),
  categories: z.array(CategoryScoreSchema),
  totals: z.object({
    total: z.number().int().nonnegative(),
    passed: z.number().int().nonnegative(),
    partial: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    blocked: z.number().int().nonnegative(),
    flaky: z.number().int().nonnegative(),
  }),
});
export type ScoreBreakdown = z.infer<typeof ScoreBreakdownSchema>;

export const RequirementTraceRowSchema = z.object({
  requirementId: z.string(),
  text: z.string(),
  status: z.enum(["verified", "partial", "failed", "untested"]),
  testCaseCodes: z.array(z.string()),
});
export type RequirementTraceRow = z.infer<typeof RequirementTraceRowSchema>;

export const CorrelatedRootCauseSchema = z.object({
  id: z.string(),
  title: z.string(),
  severity: SeveritySchema,
  primaryCategory: z.string(),
  affectedTestCases: z.array(z.string()),
  correlatedAgents: z.array(z.string()),
  rootCauseExplanation: z.string(),
  suggestedFix: z.string(),
  suspectedFiles: z.array(z.string()),
});
export type CorrelatedRootCause = z.infer<typeof CorrelatedRootCauseSchema>;

export const RoadmapItemSchema = z.object({
  priority: z.enum(["P0", "P1", "P2"]),
  title: z.string(),
  reason: z.string(),
  linkedTestCases: z.array(z.string()),
  effortHint: z.enum(["low", "medium", "high"]).optional(),
});
export type RoadmapItem = z.infer<typeof RoadmapItemSchema>;

export const RunAnalysisSchema = z.object({
  runId: z.string(),
  scoreBreakdown: ScoreBreakdownSchema,
  traceability: z.array(RequirementTraceRowSchema),
  rootCauses: z.array(CorrelatedRootCauseSchema),
  roadmap: z.object({
    p0: z.array(RoadmapItemSchema),
    p1: z.array(RoadmapItemSchema),
    p2: z.array(RoadmapItemSchema),
  }),
  executiveSummary: z.string(),
  generatedAt: z.string(),
});
export type RunAnalysis = z.infer<typeof RunAnalysisSchema>;

// === Step 9: Visual Replay Timeline & Export Schemas ===

export const ExportFormatSchema = z.enum(["html", "json", "md"]);
export type ExportFormat = z.infer<typeof ExportFormatSchema>;

export const ReplayCursorSchema = z.object({
  x: z.number(),
  y: z.number(),
  action: z.string(),
  label: z.string().optional(),
  targetRect: z
    .object({
      x: z.number(),
      y: z.number(),
      width: z.number(),
      height: z.number(),
    })
    .optional(),
});
export type ReplayCursor = z.infer<typeof ReplayCursorSchema>;

export const ReplayFrameSchema = z.object({
  index: z.number().int().nonnegative(),
  timestamp: z.string(),
  relativeMs: z.number().nonnegative(),
  agentId: z.string(),
  agentName: z.string(),
  color: z.string(),
  testCaseId: z.string().optional(),
  testCaseCode: z.string().optional(),
  eventType: z.string(),
  summary: z.string(),
  url: z.string().optional(),
  cursor: ReplayCursorSchema.optional(),
  screenshotEvidenceId: z.string().optional(),
  status: z.string().optional(),
});
export type ReplayFrame = z.infer<typeof ReplayFrameSchema>;

export const ReplayAgentSummarySchema = z.object({
  agentId: z.string(),
  agentName: z.string(),
  color: z.string(),
  eventCount: z.number().int().nonnegative(),
});
export type ReplayAgentSummary = z.infer<typeof ReplayAgentSummarySchema>;

export const ReplayTimelineSchema = z.object({
  runId: z.string(),
  totalDurationMs: z.number().nonnegative(),
  agents: z.array(ReplayAgentSummarySchema),
  frames: z.array(ReplayFrameSchema),
});
export type ReplayTimeline = z.infer<typeof ReplayTimelineSchema>;

// === Step 11: Windows Native OS Computer Use Schemas ===

export const OsRectSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
});
export type OsRect = z.infer<typeof OsRectSchema>;

export const OsWindowInfoSchema = z.object({
  handle: z.string(),
  pid: z.number().int(),
  processName: z.string(),
  title: z.string(),
  bounds: OsRectSchema,
  isMinimized: z.boolean(),
});
export type OsWindowInfo = z.infer<typeof OsWindowInfoSchema>;

export const OsUiElementSchema = z.object({
  index: z.number().int().positive(),
  controlType: z.string(),
  name: z.string(),
  automationId: z.string().optional(),
  bounds: OsRectSchema,
  cx: z.number(),
  cy: z.number(),
  isEnabled: z.boolean(),
});
export type OsUiElement = z.infer<typeof OsUiElementSchema>;

export const OsDesktopSnapshotSchema = z.object({
  driver: z.enum(["rust_native", "windows_powershell", "mock"]),
  targetWindow: OsWindowInfoSchema.optional(),
  screenWidth: z.number().int().positive(),
  screenHeight: z.number().int().positive(),
  elements: z.array(OsUiElementSchema),
  compactUiText: z.string(),
  timestamp: z.string(),
});
export type OsDesktopSnapshot = z.infer<typeof OsDesktopSnapshotSchema>;

export const OsHealthSchema = z.object({
  available: z.boolean(),
  driver: z.enum(["rust_native", "windows_powershell", "unsupported"]),
  platform: z.string(),
  rustBridgeConnected: z.boolean(),
  windowCount: z.number().int().nonnegative(),
  error: z.string().optional(),
});
export type OsHealth = z.infer<typeof OsHealthSchema>;

// === Step 12: Desktop Sandbox & Installer Schemas ===

export const DesktopSandboxKindSchema = z.enum([
  "auto",
  "windows_sandbox",
  "cloud_desktop",
  "docker_gui",
  "host_readonly",
]);
export type DesktopSandboxKind = z.infer<typeof DesktopSandboxKindSchema>;

export const SandboxCapabilitiesSchema = z.object({
  platform: z.string(),
  windowsSandboxAvailable: z.boolean(),
  windowsSandboxPath: z.string().optional(),
  dockerAvailable: z.boolean(),
  cloudSandboxConfigured: z.boolean(),
  recommended: DesktopSandboxKindSchema,
  notes: z.array(z.string()),
});
export type SandboxCapabilities = z.infer<typeof SandboxCapabilitiesSchema>;

export const CloudSandboxSettingsSchema = z.object({
  provider: z.enum(["e2b_compatible", "custom_http"]).default("e2b_compatible"),
  baseUrl: z.string().min(1),
  apiKey: z.string().optional(),
  timeoutSec: z.number().int().min(30).max(1800).default(300),
});
export type CloudSandboxSettings = z.infer<typeof CloudSandboxSettingsSchema>;

// === Step 13: Self-Healing Action Cache & Native Trace Schemas ===

export const TraceRecordingModeSchema = z.enum(["always", "on_failure", "off"]);
export type TraceRecordingMode = z.infer<typeof TraceRecordingModeSchema>;

export const CachedSelectorSchema = z.object({
  css: z.string().optional(),
  testId: z.string().optional(),
  id: z.string().optional(),
  name: z.string().optional(),
  placeholder: z.string().optional(),
  role: z.string().optional(),
  accessibleName: z.string().optional(),
  tagName: z.string().optional(),
  textSnippet: z.string().optional(),
  lastRect: z
    .object({
      x: z.number(),
      y: z.number(),
      width: z.number(),
      height: z.number(),
    })
    .optional(),
});
export type CachedSelector = z.infer<typeof CachedSelectorSchema>;

export const ActionCacheEntrySchema = z.object({
  cacheKey: z.string(),
  urlPattern: z.string(),
  actionType: z.enum(["click", "type", "select"]),
  actionIntent: z.string(),
  selector: CachedSelectorSchema,
  hitCount: z.number().int().nonnegative(),
  failCount: z.number().int().nonnegative(),
  healCount: z.number().int().nonnegative(),
  lastVerifiedAt: z.string(),
  lastHealedAt: z.string().optional(),
});
export type ActionCacheEntry = z.infer<typeof ActionCacheEntrySchema>;

export const ActionCacheStatsSchema = z.object({
  totalActions: z.number().int().nonnegative(),
  totalHits: z.number().int().nonnegative(),
  totalHeals: z.number().int().nonnegative(),
  cachedFlows: z.number().int().nonnegative(),
  estimatedTokensSaved: z.number().int().nonnegative(),
  entries: z.array(ActionCacheEntrySchema),
});
export type ActionCacheStats = z.infer<typeof ActionCacheStatsSchema>;

export const TraceActionEntrySchema = z.object({
  title: z.string(),
  apiName: z.string(),
  startTimeMs: z.number(),
  durationMs: z.number(),
  error: z.string().optional(),
  pageId: z.string().optional(),
});
export type TraceActionEntry = z.infer<typeof TraceActionEntrySchema>;

export const TraceNetworkEntrySchema = z.object({
  method: z.string(),
  url: z.string(),
  status: z.number(),
  startTimeMs: z.number(),
  durationMs: z.number(),
  contentType: z.string().optional(),
});
export type TraceNetworkEntry = z.infer<typeof TraceNetworkEntrySchema>;

export const TraceSummarySchema = z.object({
  evidenceId: z.string(),
  zipSizeBytes: z.number().int().nonnegative(),
  totalDurationMs: z.number().nonnegative(),
  actions: z.array(TraceActionEntrySchema),
  networkWaterfall: z.array(TraceNetworkEntrySchema),
  consoleCount: z.number().int().nonnegative(),
  errorCount: z.number().int().nonnegative(),
});
export type TraceSummary = z.infer<typeof TraceSummarySchema>;

// === Step 14: Git-Diff Smart Retest & Run-to-Run Regression Diff Schemas ===

export const GitChangedFileSchema = z.object({
  path: z.string(),
  status: z.enum(["added", "modified", "deleted", "renamed", "untracked"]),
});
export type GitChangedFile = z.infer<typeof GitChangedFileSchema>;

export const GitRepoSnapshotSchema = z.object({
  isGitRepo: z.boolean(),
  branch: z.string().optional(),
  commitSha: z.string().optional(),
  shortSha: z.string().optional(),
  dirty: z.boolean(),
  error: z.string().optional(),
});
export type GitRepoSnapshot = z.infer<typeof GitRepoSnapshotSchema>;

export const SmartRetestItemSchema = z.object({
  testCaseId: z.string(),
  code: z.string(),
  title: z.string(),
  category: z.string(),
  agentType: z.string(),
  previousStatus: z.string(),
  selected: z.boolean(),
  reasons: z.array(z.string()),
  isPrerequisite: z.boolean().optional(),
});
export type SmartRetestItem = z.infer<typeof SmartRetestItemSchema>;

export const SmartRetestPreviewSchema = z.object({
  baseRunId: z.string(),
  repoPath: z.string(),
  baseRefUsed: z.string(),
  currentCommit: z.string().optional(),
  branch: z.string().optional(),
  changedFiles: z.array(GitChangedFileSchema),
  impactedRoutes: z.array(z.string()),
  impactedTables: z.array(z.string()),
  items: z.array(SmartRetestItemSchema),
  selectedCount: z.number().int().nonnegative(),
  skippedCount: z.number().int().nonnegative(),
  estimatedSavingsPct: z.number().int().min(0).max(100),
  warning: z.string().optional(),
});
export type SmartRetestPreview = z.infer<typeof SmartRetestPreviewSchema>;

export const TestCaseDiffStatusSchema = z.enum([
  "fixed",
  "regressed",
  "still_failing",
  "still_passing",
  "added",
  "removed",
  "newly_flaky",
  "other",
]);
export type TestCaseDiffStatus = z.infer<typeof TestCaseDiffStatusSchema>;

export const TestCaseDiffItemSchema = z.object({
  code: z.string(),
  title: z.string(),
  category: z.string(),
  agentType: z.string(),
  baseStatus: z.string().optional(),
  targetStatus: z.string().optional(),
  baseSeverity: z.string().optional(),
  targetSeverity: z.string().optional(),
  targetActual: z.string().optional(),
  diffStatus: TestCaseDiffStatusSchema,
});
export type TestCaseDiffItem = z.infer<typeof TestCaseDiffItemSchema>;

export const CategoryScoreDeltaSchema = z.object({
  key: ScoreBucketKeySchema,
  label: z.string(),
  basePoints: z.number(),
  targetPoints: z.number(),
  deltaPoints: z.number(),
  baseEffectiveWeight: z.number(),
  targetEffectiveWeight: z.number(),
});
export type CategoryScoreDelta = z.infer<typeof CategoryScoreDeltaSchema>;

export const RunDiffVerdictSchema = z.enum([
  "IMPROVED",
  "REGRESSED",
  "UNCHANGED",
  "MIXED",
]);
export type RunDiffVerdict = z.infer<typeof RunDiffVerdictSchema>;

export const RunDiffResultSchema = z.object({
  baseRun: z.object({
    id: z.string(),
    projectName: z.string(),
    score: z.number().nullable(),
    releaseGate: z.string().nullable(),
    totalCostUsd: z.number(),
    gitCommit: z.string().nullable().optional(),
    gitBranch: z.string().nullable().optional(),
    startedAt: z.string().nullable().optional(),
  }),
  targetRun: z.object({
    id: z.string(),
    projectName: z.string(),
    score: z.number().nullable(),
    releaseGate: z.string().nullable(),
    totalCostUsd: z.number(),
    gitCommit: z.string().nullable().optional(),
    gitBranch: z.string().nullable().optional(),
    startedAt: z.string().nullable().optional(),
  }),
  verdict: RunDiffVerdictSchema,
  scoreDelta: z.number(),
  costDeltaUsd: z.number(),
  summary: z.object({
    fixed: z.number().int().nonnegative(),
    regressed: z.number().int().nonnegative(),
    stillFailing: z.number().int().nonnegative(),
    stillPassing: z.number().int().nonnegative(),
    added: z.number().int().nonnegative(),
    removed: z.number().int().nonnegative(),
    newlyFlaky: z.number().int().nonnegative(),
  }),
  categoryDeltas: z.array(CategoryScoreDeltaSchema),
  items: z.array(TestCaseDiffItemSchema),
});
export type RunDiffResult = z.infer<typeof RunDiffResultSchema>;

// === Step 15: Coding Agent Fix Handoff & System Doctor Schemas ===

export const HandoffTargetAgentSchema = z.enum([
  "generic",
  "claude_code",
  "codex",
  "antigravity",
  "opencode",
]);
export type HandoffTargetAgent = z.infer<typeof HandoffTargetAgentSchema>;

export const HandoffFormatSchema = z.enum(["prompt", "json"]);
export type HandoffFormat = z.infer<typeof HandoffFormatSchema>;

export const FixHandoffTaskSchema = z.object({
  id: z.string(),
  priority: z.enum(["P0", "P1", "P2"]),
  title: z.string(),
  severity: SeveritySchema,
  category: z.string(),
  affectedTestCases: z.array(z.string()),
  suspectedFiles: z.array(z.string()),
  reproSteps: z.array(z.string()),
  evidenceSnippets: z.array(z.string()),
  suggestedFix: z.string(),
  acceptanceCriteria: z.string(),
});
export type FixHandoffTask = z.infer<typeof FixHandoffTaskSchema>;

export const FixHandoffPackSchema = z.object({
  schemaVersion: z.literal("1.0"),
  generatedAt: z.string(),
  runId: z.string(),
  projectName: z.string(),
  targetUrl: z.string().nullable().optional(),
  repoPath: z.string().nullable().optional(),
  gitBranch: z.string().nullable().optional(),
  gitCommit: z.string().nullable().optional(),
  score: z.number(),
  releaseGate: z.string(),
  targetAgent: HandoffTargetAgentSchema,
  estimatedTokens: z.number().int().nonnegative(),
  tasks: z.array(FixHandoffTaskSchema),
  verificationHint: z.string(),
  markdownPrompt: z.string(),
});
export type FixHandoffPack = z.infer<typeof FixHandoffPackSchema>;

export const DoctorCheckItemSchema = z.object({
  id: z.string(),
  label: z.string(),
  status: z.enum(["ok", "warn", "missing"]),
  detail: z.string(),
  actionHint: z.string().optional(),
});
export type DoctorCheckItem = z.infer<typeof DoctorCheckItemSchema>;

export const SystemDoctorReportSchema = z.object({
  ok: z.boolean(),
  platform: z.string(),
  arch: z.string(),
  version: z.string(),
  checkedAt: z.string(),
  checks: z.array(DoctorCheckItemSchema),
});
export type SystemDoctorReport = z.infer<typeof SystemDoctorReportSchema>;
