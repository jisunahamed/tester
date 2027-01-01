import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  AuditConfig,
  DiscoveryResult,
  MasterTestPlan,
} from "@torve-qa/shared";
import { getDb } from "../../db/client";
import { TorveCatalog } from "../../llm/torve-catalog";
import { TorveModelRouter } from "../../llm/router";
import type { LLMRequest, LLMResponse, LLMTransport } from "../../llm/transport";
import {
  applyProdSafeFilter,
  detectProductionRisk,
  validateExecutionMode,
} from "../mode-policy";
import {
  ExecutionModePolicyError,
  generateMasterTestPlan,
  validateAndBreakCycles,
} from "../test-planner";

describe("Execution Mode Policy & Master Test Planner", () => {
  test("detectProductionRisk distinguishes local/staging from production domains", () => {
    expect(detectProductionRisk("http://localhost:3000").isLikelyProd).toBe(
      false
    );
    expect(detectProductionRisk("http://127.0.0.1:8080").isLikelyProd).toBe(
      false
    );
    expect(
      detectProductionRisk("https://staging.torveai.com").isLikelyProd
    ).toBe(false);
    expect(
      detectProductionRisk("https://app-git-main-acme.vercel.app").isLikelyProd
    ).toBe(false);

    const prod = detectProductionRisk("https://torveai.com");
    expect(prod.isLikelyProd).toBe(true);
    expect(prod.reasons.length).toBeGreaterThan(0);
  });

  test("enforces full, override, and prod_safe policy rules", () => {
    const prodRisk = detectProductionRisk("https://torveai.com");

    // full on prod without confirmation -> blocked with warning
    const fullProd = validateExecutionMode(
      { executionMode: "full", allowLiveFullTest: false },
      prodRisk
    );
    expect(fullProd.allowed).toBe(false);
    expect(fullProd.requiresConfirmation).toBe(true);

    // override without allowLiveFullTest -> blocked
    const overrideNoConfirm = validateExecutionMode(
      { executionMode: "override", allowLiveFullTest: false },
      prodRisk
    );
    expect(overrideNoConfirm.allowed).toBe(false);

    // override WITH allowLiveFullTest -> allowed
    const overrideOk = validateExecutionMode(
      { executionMode: "override", allowLiveFullTest: true },
      prodRisk
    );
    expect(overrideOk.allowed).toBe(true);

    // prod_safe -> always allowed & filters destructive cases
    const safeOk = validateExecutionMode(
      { executionMode: "prod_safe" },
      prodRisk
    );
    expect(safeOk.allowed).toBe(true);

    const filtered = applyProdSafeFilter([
      {
        code: "TC_DEL",
        requirementIds: [],
        category: "functional",
        title: "Delete user account permanently",
        agentType: "browser_functional",
        priority: "p1",
        dependsOn: [],
        steps: ["Click delete account and confirm."],
        expected: "Account is removed.",
        requiresDestructive: true,
      },
    ]);
    expect(filtered[0].requiresDestructive).toBe(false);
    expect(filtered[0].title).toContain("[SAFE SMOKE]");
  });

  test("validateAndBreakCycles removes cyclic and dangling dependsOn edges", () => {
    const { testCases, brokenEdges } = validateAndBreakCycles([
      {
        code: "TC_A",
        requirementIds: [],
        category: "functional",
        title: "A",
        agentType: "browser_functional",
        priority: "p0",
        dependsOn: ["TC_B", "TC_MISSING"],
        steps: ["step"],
        expected: "ok",
        requiresDestructive: false,
      },
      {
        code: "TC_B",
        requirementIds: [],
        category: "functional",
        title: "B",
        agentType: "browser_functional",
        priority: "p1",
        dependsOn: ["TC_A"],
        steps: ["step"],
        expected: "ok",
        requiresDestructive: false,
      },
    ]);

    expect(brokenEdges).toBe(1);
    const tcA = testCases.find((t) => t.code === "TC_A")!;
    const tcB = testCases.find((t) => t.code === "TC_B")!;
    expect(tcA.dependsOn).toEqual(["TC_B"]);
    expect(tcB.dependsOn).toEqual([]);
  });

  test("generateMasterTestPlan persists runs + test_cases in SQLite and breaks cycles", async () => {
    const dir = mkdtempSync(join(tmpdir(), "torve-qa-plan-"));
    const db = getDb(join(dir, "plan.sqlite"));
    const catalog = new TorveCatalog(db);

    const mockPlan: MasterTestPlan = {
      summary: "Mock QA plan",
      estimatedAgents: 2,
      requirements: [{ id: "REQ_01", text: "User login works" }],
      testCases: [
        {
          code: "TC_001",
          requirementIds: ["REQ_01"],
          category: "requirement",
          title: "Login happy path",
          agentType: "browser_functional",
          priority: "p0",
          dependsOn: ["TC_002"], // intentional cycle
          steps: ["Open /login", "Submit valid credentials"],
          expected: "Redirects to /dashboard",
          requiresDestructive: false,
          targetRoute: "/login",
        },
        {
          code: "TC_002",
          requirementIds: [],
          category: "security",
          title: "Delete admin role check",
          agentType: "security_hygiene",
          priority: "p1",
          dependsOn: ["TC_001"], // intentional cycle
          steps: ["Attempt delete admin endpoint"],
          expected: "Blocked with 403",
          requiresDestructive: true,
          targetRoute: "/api/admin",
        },
      ],
    };

    const transport: LLMTransport = {
      async generate(req: LLMRequest): Promise<LLMResponse> {
        return {
          text: JSON.stringify(mockPlan),
          toolCalls: [],
          object: mockPlan,
          usage: {
            promptTokens: 300,
            completionTokens: 200,
            cachedTokens: 0,
            totalTokens: 500,
          },
          latencyMs: 12,
          modelId: req.modelId,
        };
      },
    };

    const router = new TorveModelRouter({ db, catalog, transport });

    const config: AuditConfig = {
      projectName: "Fixture App",
      targetType: "web",
      targetUrl: "https://staging.example.test",
      executionMode: "prod_safe",
      modelPreset: "balanced",
      maxParallelAgents: 4,
      credentials: [{ role: "user_a", email: "a@test.com", password: "secret" }],
    };

    const discovery: DiscoveryResult = {
      fingerprintHash: "abc123",
      cached: false,
      stacks: ["Next.js"],
      detectedTargetType: "web",
      routes: [{ path: "/login", source: "repo" }],
      apiEndpoints: [{ path: "/api/admin", method: "DELETE", source: "repo" }],
      dbTables: [],
      requirements: [{ id: "REQ_01", text: "User login works" }],
      prodRisk: { isLikelyProd: false, reasons: [] },
      summary: "Fixture",
    };

    try {
      const result = await generateMasterTestPlan({
        config,
        discovery,
        router,
        db,
      });

      expect(result.brokenCycles).toBe(1);
      expect(result.run.project_name).toBe("Fixture App");
      expect(result.testCases.length).toBe(2);

      // Verify prod_safe neutralized destructive TC_002
      const tc2 = result.testCases.find((t) => t.code === "TC_002")!;
      expect(tc2.requires_destructive).toBe(0);
      expect(tc2.title).toContain("[SAFE SMOKE]");

      // Verify persisted in SQLite
      const stored = db.listTestCases(result.run.id);
      expect(stored.length).toBe(2);

      // Also verify full mode on prod throws ExecutionModePolicyError
      await expect(
        generateMasterTestPlan({
          config: {
            ...config,
            targetUrl: "https://live-prod.com",
            executionMode: "full",
            allowLiveFullTest: false,
          },
          discovery: {
            ...discovery,
            prodRisk: detectProductionRisk("https://live-prod.com"),
          },
          router,
          db,
        })
      ).rejects.toThrow(ExecutionModePolicyError);
    } finally {
      db.close();
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // Ignore Windows SQLite WAL handle timing
      }
    }
  });
});
