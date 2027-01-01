import { randomUUID } from "node:crypto";
import {
  MasterTestPlanSchema,
  type AuditConfig,
  type DiscoveryResult,
  type MasterTestPlan,
  type PlannedTestCase,
  type RunRecord,
  type TestCaseRecord,
} from "@torve-qa/shared";
import type { DbContext } from "../db/client";
import type { TorveModelRouter } from "../llm/router";
import { getGitSnapshot } from "../regression/git-diff";
import type { WsHub } from "../ws/hub";
import { applyProdSafeFilter, validateExecutionMode } from "./mode-policy";

export class ExecutionModePolicyError extends Error {
  readonly warnings: string[];
  readonly requiresConfirmation: boolean;

  constructor(message: string, warnings: string[], requiresConfirmation: boolean) {
    super(message);
    this.name = "ExecutionModePolicyError";
    this.warnings = warnings;
    this.requiresConfirmation = requiresConfirmation;
  }
}

/**
 * Deterministically drops invalid dependsOn references and breaks any cycles
 * so the Step 6 DAG scheduler can never deadlock.
 */
export function validateAndBreakCycles(
  testCases: PlannedTestCase[]
): { testCases: PlannedTestCase[]; brokenEdges: number } {
  const validCodes = new Set(testCases.map((tc) => tc.code));
  const sanitized: PlannedTestCase[] = testCases.map((tc) => ({
    ...tc,
    dependsOn: Array.from(
      new Set(
        tc.dependsOn.filter((dep) => dep !== tc.code && validCodes.has(dep))
      )
    ),
  }));

  const byCode = new Map<string, PlannedTestCase>();
  for (const tc of sanitized) {
    byCode.set(tc.code, tc);
  }

  let brokenEdges = 0;
  const state = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=done

  function dfs(code: string): void {
    state.set(code, 1);
    const tc = byCode.get(code);
    if (!tc) {
      state.set(code, 2);
      return;
    }

    const keptDeps: string[] = [];
    for (const dep of tc.dependsOn) {
      const depState = state.get(dep) ?? 0;
      if (depState === 1) {
        // Back-edge detected -> break cycle
        brokenEdges += 1;
        continue;
      }
      keptDeps.push(dep);
      if (depState === 0) {
        dfs(dep);
      }
    }
    tc.dependsOn = keptDeps;
    state.set(code, 2);
  }

  for (const tc of sanitized) {
    if ((state.get(tc.code) ?? 0) === 0) {
      dfs(tc.code);
    }
  }

  return { testCases: sanitized, brokenEdges };
}

function buildPlannerPrompt(
  config: AuditConfig,
  discovery: DiscoveryResult
): string {
  // Never leak raw passwords/tokens to the LLM — only role names
  const credRoles = config.credentials.map((c) => c.role).filter(Boolean);

  const lines: string[] = [
    `You are Torve QA's Master QA Architect. Design a comprehensive, executable QA Test Plan for the target application.`,
    ``,
    `Project: ${config.projectName}`,
    `Target Type: ${config.targetType}`,
    `Target URL: ${config.targetUrl ?? "(none)"}`,
    `Execution Mode: ${config.executionMode}`,
    `Credential Roles Available: ${credRoles.length > 0 ? credRoles.join(", ") : "none (unauthenticated only)"}`,
    `Detected Stacks: ${discovery.stacks.join(", ") || "unknown"}`,
    `Production Risk: ${discovery.prodRisk.isLikelyProd ? "YES — " + discovery.prodRisk.reasons.join("; ") : "No"}`,
    ``,
    `UI Routes (${discovery.routes.length}):`,
    ...discovery.routes
      .slice(0, 30)
      .map((r) => `- ${r.path}${r.filePath ? ` (${r.filePath})` : ""}`),
    ``,
    `API Endpoints (${discovery.apiEndpoints.length}):`,
    ...discovery.apiEndpoints
      .slice(0, 30)
      .map((e) => `- ${e.method ?? "ANY"} ${e.path}`),
    ``,
    `DB Tables (${discovery.dbTables.length}):`,
    ...discovery.dbTables
      .slice(0, 20)
      .map(
        (t) =>
          `- ${t.name} [cols: ${t.columns.slice(0, 8).join(", ")}]${t.hasRlsHint ? " (RLS enabled)" : ""}`
      ),
    ``,
    `Requirements (${discovery.requirements.length}):`,
    ...discovery.requirements.slice(0, 30).map((r) => `- ${r.id}: ${r.text}`),
    ``,
    `Cover all 8 traditional QA categories with concise, deterministic test cases (TC_001, TC_002, ...):`,
    `1. requirement (mapped 1:1 to REQ_* IDs when present)`,
    `2. functional (happy paths: login, core CRUD, main flows)`,
    `3. negative (wrong password, invalid email, empty form submit, duplicate entry, invalid IDs)`,
    `4. edge (very long text, special chars, double-click submit, refresh mid-flow)`,
    `5. ui (desktop + mobile viewport checks, console errors, broken assets)`,
    `6. api (4xx/5xx handling, missing required fields, malformed JSON, invalid bearer token)`,
    `7. db_rls (when DB/Supabase detected or dbUrl provided: persistence check, cross-user RLS isolation)`,
    `8. security (unauthenticated access to protected routes, secret leak scan, basic XSS input sanitization)`,
    ``,
    `Return valid JSON matching the MasterTestPlan schema. Keep dependsOn strictly acyclic and referencing only valid TC codes.`,
  ];

  return lines.join("\n");
}

export function buildDryRunTemplatePlan(
  config: AuditConfig,
  discovery: DiscoveryResult
): MasterTestPlan {
  if (config.targetType === "extension") {
    return {
      summary: `Extension QA plan generated for ${config.projectName} (3 test cases, dry-run mode).`,
      estimatedAgents: 2,
      requirements: discovery.requirements,
      testCases: [
        {
          code: "TC_EXT_01",
          requirementIds: [],
          category: "security",
          title: "Manifest V2/V3 schema & permission hygiene audit",
          agentType: "extension_runner",
          priority: "p0",
          dependsOn: [],
          steps: [
            "Validate manifest.json fields and verify all referenced files exist.",
            "Inspect permissions and host_permissions for overly broad access.",
          ],
          expected: "Valid manifest with zero missing assets.",
          requiresDestructive: false,
        },
        {
          code: "TC_EXT_02",
          requirementIds: [],
          category: "functional",
          title: "Load extension in Chromium & exercise popup UI",
          agentType: "extension_runner",
          priority: "p0",
          dependsOn: ["TC_EXT_01"],
          steps: [
            "Resolve extensionId from service worker / background page.",
            "Open popup page and interact with primary controls.",
          ],
          expected: "Popup loads cleanly with zero uncaught errors.",
          requiresDestructive: false,
        },
        {
          code: "TC_EXT_03",
          requirementIds: [],
          category: "ui",
          title: "Verify content script injection on target site",
          agentType: "extension_runner",
          priority: "p1",
          dependsOn: ["TC_EXT_02"],
          steps: [
            `Navigate to ${config.targetUrl ?? "target website"}.`,
            "Verify content script runs cleanly without page errors.",
          ],
          expected: "Content script executes cleanly with zero errors.",
          requiresDestructive: false,
          targetRoute: config.targetUrl,
        },
      ],
    };
  }

  if (config.targetType === "cli") {
    return {
      summary: `CLI QA plan generated for ${config.projectName} (3 test cases, dry-run mode).`,
      estimatedAgents: 2,
      requirements: discovery.requirements,
      testCases: [
        {
          code: "TC_CLI_01",
          requirementIds: [],
          category: "functional",
          title: "Baseline --help & --version probe",
          agentType: "cli_runner",
          priority: "p0",
          dependsOn: [],
          steps: [
            "Run target CLI with --help and --version inside isolated temp dir.",
            "Verify clean exit codes and readable usage output.",
          ],
          expected: "Exits 0 with valid help/version text.",
          requiresDestructive: false,
        },
        {
          code: "TC_CLI_02",
          requirementIds: [],
          category: "negative",
          title: "Invalid flag & error handling check",
          agentType: "cli_runner",
          priority: "p1",
          dependsOn: ["TC_CLI_01"],
          steps: [
            "Pass unknown flag --torve-unknown-flag-999.",
            "Verify non-zero exit without unhandled stack trace.",
          ],
          expected: "Graceful error message and clean non-zero exit code.",
          requiresDestructive: false,
        },
        {
          code: "TC_CLI_03",
          requirementIds: [],
          category: "edge",
          title: "Sandboxed file I/O & timeout resilience",
          agentType: "cli_runner",
          priority: "p1",
          dependsOn: ["TC_CLI_01"],
          steps: [
            "Create sample input file in temp dir and run CLI subcommand.",
            "Verify no files written outside temp sandbox.",
          ],
          expected: "Produces expected output safely inside temp workspace.",
          requiresDestructive: false,
        },
      ],
    };
  }

  if (config.targetType === "desktop") {
    return {
      summary: `Desktop QA plan generated for ${config.projectName} (3 test cases, dry-run mode).`,
      estimatedAgents: 1,
      requirements: discovery.requirements,
      testCases: [
        {
          code: "TC_OS_01",
          requirementIds: [],
          category: "functional",
          title: "Installer integrity & clean sandbox installation",
          agentType: "os_desktop",
          priority: "p0",
          dependsOn: [],
          steps: [
            "Inspect installer SHA-256 and file metadata.",
            "Provision disposable sandbox and run installer.",
          ],
          expected: "Installer completes cleanly inside sandbox without errors.",
          requiresDestructive: false,
        },
        {
          code: "TC_OS_02",
          requirementIds: [],
          category: "ui",
          title: "Application launch & core GUI workflow",
          agentType: "os_desktop",
          priority: "p0",
          dependsOn: ["TC_OS_01"],
          steps: [
            "Capture desktop screenshot and inspect UI Automation tree.",
            "Exercise primary controls and verify expected window state.",
          ],
          expected: "Application launches and responds cleanly.",
          requiresDestructive: false,
        },
        {
          code: "TC_OS_03",
          requirementIds: [],
          category: "edge",
          title: "Clean uninstall & leftover hygiene check",
          agentType: "os_desktop",
          priority: "p1",
          dependsOn: ["TC_OS_02"],
          steps: [
            "Execute uninstall command inside sandbox.",
            "Verify registry entries and install directory are removed.",
          ],
          expected: "Zero leftover registry keys or install folders remain.",
          requiresDestructive: false,
        },
      ],
    };
  }

  const firstRoute = discovery.routes[0]?.path ?? "/";
  const firstApi = discovery.apiEndpoints[0]?.path ?? "/api/health";
  const hasDb = discovery.dbTables.length > 0 || Boolean(config.dbUrl?.trim());
  const reqCases: PlannedTestCase[] = discovery.requirements
    .slice(0, 6)
    .map((req, idx) => ({
      code: `TC_REQ_${String(idx + 1).padStart(2, "0")}`,
      requirementIds: [req.id],
      category: "requirement",
      title: `Verify ${req.id}: ${req.text.slice(0, 72)}`,
      agentType: "requirements_auditor",
      priority: "p0",
      dependsOn: [],
      steps: [
        `Navigate to ${firstRoute}.`,
        `Exercise the workflow corresponding to: ${req.text}`,
        "Capture DOM and screenshot evidence.",
      ],
      expected: `Requirement ${req.id} behaves as specified with zero errors.`,
      requiresDestructive: false,
      targetRoute: firstRoute,
    }));

  const coreCases: PlannedTestCase[] = [
    {
      code: "TC_001",
      requirementIds: [],
      category: "functional",
      title: "Core page load and primary navigation smoke",
      agentType: "browser_functional",
      priority: "p0",
      dependsOn: [],
      steps: [
        `Open ${firstRoute} in desktop viewport.`,
        "Verify primary layout renders with no console errors.",
        "Navigate across key links.",
      ],
      expected: "Primary views load cleanly with HTTP 2xx/3xx and zero uncaught exceptions.",
      requiresDestructive: false,
      targetRoute: firstRoute,
    },
    {
      code: "TC_002",
      requirementIds: [],
      category: "negative",
      title: "Invalid login / empty form submission validation",
      agentType: "browser_functional",
      priority: "p1",
      dependsOn: ["TC_001"],
      steps: [
        "Open auth or primary form route.",
        "Submit empty fields and invalid email/password.",
      ],
      expected: "Form shows clear inline validation errors without crashing.",
      requiresDestructive: false,
      targetRoute: discovery.routes.find((r) => /login|auth/i.test(r.path))?.path ?? firstRoute,
    },
    {
      code: "TC_003",
      requirementIds: [],
      category: "edge",
      title: "Boundary input & mid-flow refresh resilience",
      agentType: "browser_functional",
      priority: "p2",
      dependsOn: ["TC_001"],
      steps: [
        "Enter long string (250+ chars) and special characters into text inputs.",
        "Double-click submit or reload mid-flow.",
      ],
      expected: "UI remains responsive with no duplicate submissions or unhandled errors.",
      requiresDestructive: false,
      targetRoute: firstRoute,
    },
    {
      code: "TC_004",
      requirementIds: [],
      category: "ui",
      title: "Responsive layout check (desktop + mobile viewport)",
      agentType: "ui_inspector",
      priority: "p1",
      dependsOn: ["TC_001"],
      steps: [
        `Inspect ${firstRoute} at 1440x900 and 390x844.`,
        "Check for horizontal overflow, clipped text, and broken assets.",
      ],
      expected: "No broken images, no horizontal overflow, readable contrast.",
      requiresDestructive: false,
      targetRoute: firstRoute,
    },
    {
      code: "TC_005",
      requirementIds: [],
      category: "api",
      title: `API negative & malformed payload probe (${firstApi})`,
      agentType: "api_fuzzer",
      priority: "p1",
      dependsOn: [],
      steps: [
        `Send GET/POST to ${firstApi} with missing fields and invalid JSON.`,
        "Test invalid bearer token header.",
      ],
      expected: "Returns structured 4xx error responses without leaking stack traces.",
      requiresDestructive: false,
      targetRoute: firstApi,
    },
    {
      code: "TC_006",
      requirementIds: [],
      category: "security",
      title: "Unauthenticated route guard & basic XSS sanitization",
      agentType: "security_hygiene",
      priority: "p0",
      dependsOn: ["TC_001"],
      steps: [
        "Request protected routes without session cookie/token.",
        "Verify inputs escape `<script>alert(1)</script>` payloads.",
      ],
      expected: "Protected routes redirect or return 401/403; XSS payload is not executed.",
      requiresDestructive: false,
      targetRoute: firstRoute,
    },
  ];

  if (hasDb) {
    coreCases.push({
      code: "TC_007",
      requirementIds: [],
      category: "db_rls",
      title: "Database persistence & cross-user RLS isolation check",
      agentType: "db_rls",
      priority: "p0",
      dependsOn: ["TC_001"],
      steps: [
        "Verify User A cannot read or mutate User B records.",
        "Confirm discovered tables enforce Row Level Security.",
      ],
      expected: "RLS blocks unauthorized cross-tenant access cleanly.",
      requiresDestructive: false,
      targetRoute: discovery.dbTables[0]?.name,
    });
  }

  return {
    summary: `Template QA plan generated for ${config.projectName} (${reqCases.length + coreCases.length} test cases, dry-run mode).`,
    estimatedAgents: Math.min(config.maxParallelAgents, 6),
    requirements: discovery.requirements,
    testCases: [...reqCases, ...coreCases],
  };
}

export interface GenerateMasterTestPlanParams {
  config: AuditConfig;
  discovery: DiscoveryResult;
  router?: TorveModelRouter;
  db: DbContext;
  hub?: WsHub;
  runId?: string;
  dryRunTemplate?: boolean;
}

export interface GenerateMasterTestPlanResult {
  run: RunRecord;
  testCases: TestCaseRecord[];
  plan: MasterTestPlan;
  warnings: string[];
  brokenCycles: number;
}

export async function generateMasterTestPlan(
  params: GenerateMasterTestPlanParams
): Promise<GenerateMasterTestPlanResult> {
  const { config, discovery, db, hub } = params;
  const runId = params.runId ?? `run_${randomUUID().slice(0, 8)}`;

  const validation = validateExecutionMode(config, discovery.prodRisk);
  if (!validation.allowed) {
    throw new ExecutionModePolicyError(
      validation.error ?? "Execution mode blocked by policy.",
      validation.warnings,
      validation.requiresConfirmation
    );
  }

  hub?.broadcast({
    type: "run:status",
    timestamp: new Date().toISOString(),
    payload: {
      runId,
      status: "planning",
      message: `Generating Master Test Plan for ${config.projectName}...`,
    },
  });

  let rawPlan: MasterTestPlan;
  if (params.dryRunTemplate || !params.router) {
    rawPlan = buildDryRunTemplatePlan(config, discovery);
  } else {
    const prompt = buildPlannerPrompt(config, discovery);
    const res = await params.router.generate({
      runId,
      role: "orchestrator",
      preset: config.modelPreset,
      request: {
        messages: [
          {
            role: "system",
            content:
              "You are a senior QA Architect. Produce structured, thorough, acyclic MasterTestPlan JSON.",
          },
          { role: "user", content: prompt },
        ],
        schema: MasterTestPlanSchema,
        maxTokens: 8192,
      },
    });
    rawPlan = MasterTestPlanSchema.parse(res.object);
  }

  // Apply prod_safe filter if requested
  let processedCases =
    config.executionMode === "prod_safe"
      ? applyProdSafeFilter(rawPlan.testCases)
      : rawPlan.testCases;

  // Validate DAG and break any cycles
  const dagResult = validateAndBreakCycles(processedCases);
  processedCases = dagResult.testCases;

  const finalPlan: MasterTestPlan = {
    ...rawPlan,
    testCases: processedCases,
  };

  const startedAt = new Date().toISOString();
  const gitSnap = config.repoPath?.trim()
    ? await getGitSnapshot(config.repoPath.trim()).catch(() => null)
    : null;
  const safeConfigToStore = {
    ...config,
    // Keep credentials shape in config_json without echoing passwords in API lists
    credentials: config.credentials.map((c) => ({
      role: c.role,
      email: c.email,
      username: c.username,
      hasPassword: Boolean(c.password),
      hasToken: Boolean(c.token),
    })),
  };

  db.db.transaction(() => {
    db.db
      .prepare(
        `INSERT INTO runs (
          id, project_name, target_type, target_url, repo_path,
          execution_mode, model_preset, status, score, release_gate,
          total_cost_usd, config_json, started_at, finished_at,
          git_commit, git_branch
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 0, ?, ?, NULL, ?, ?)`
      )
      .run(
        runId,
        config.projectName,
        config.targetType,
        config.targetUrl ?? null,
        config.repoPath ?? null,
        config.executionMode,
        config.modelPreset,
        "idle",
        JSON.stringify(safeConfigToStore),
        startedAt,
        gitSnap?.commitSha ?? null,
        gitSnap?.branch ?? null
      );

    const insertTc = db.db.prepare(
      `INSERT INTO test_cases (
        id, run_id, code, category, title, agent_type, priority,
        steps_json, expected, actual, status, severity, duration_ms,
        depends_on_json, requirement_ids_json, requires_destructive, target_route
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'pending', NULL, NULL, ?, ?, ?, ?)`
    );

    for (const tc of processedCases) {
      const tcId = `tc_${randomUUID().slice(0, 8)}`;
      insertTc.run(
        tcId,
        runId,
        tc.code,
        tc.category,
        tc.title,
        tc.agentType,
        tc.priority,
        JSON.stringify(tc.steps),
        tc.expected,
        JSON.stringify(tc.dependsOn),
        JSON.stringify(tc.requirementIds),
        tc.requiresDestructive ? 1 : 0,
        tc.targetRoute ?? null
      );
    }
  })();

  const run = db.getRun(runId)!;
  const testCases = db.listTestCases(runId);

  hub?.broadcast({
    type: "run:status",
    timestamp: new Date().toISOString(),
    payload: {
      runId,
      status: "idle",
      message: `Master Test Plan ready (${testCases.length} test cases).`,
    },
  });

  return {
    run,
    testCases,
    plan: finalPlan,
    warnings: validation.warnings,
    brokenCycles: dagResult.brokenEdges,
  };
}
