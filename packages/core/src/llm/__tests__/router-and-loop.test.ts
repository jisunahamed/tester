import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { getDb } from "../../db/client";
import { WsHub } from "../../ws/hub";
import { runAgentLoop } from "../agent-loop";
import {
  BudgetExceededError,
  MODEL_PRESETS_KEY,
  TorveModelRouter,
} from "../router";
import { DEFAULT_MODEL_PRESETS, TorveCatalog } from "../torve-catalog";
import type { LLMRequest, LLMResponse, LLMTransport } from "../transport";

function createTestEnv() {
  const dir = mkdtempSync(join(tmpdir(), "torve-qa-test-"));
  const db = getDb(join(dir, "test.sqlite"));
  const catalog = new TorveCatalog(db);
  const hub = new WsHub();
  return {
    db,
    catalog,
    hub,
    cleanup: () => {
      db.close();
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // Windows may briefly hold SQLite WAL handle after close()
      }
    },
  };
}

describe("TorveModelRouter & runAgentLoop", () => {
  test("falls back to fallback model when primary fails with 429/500", async () => {
    const env = createTestEnv();
    try {
      const calledModels: string[] = [];
      const transport: LLMTransport = {
        async generate(req: LLMRequest): Promise<LLMResponse> {
          calledModels.push(req.modelId);
          if (calledModels.length === 1) {
            throw new Error("HTTP 429 Too Many Requests");
          }
          return {
            text: "Recovered via fallback",
            toolCalls: [],
            usage: {
              promptTokens: 200,
              completionTokens: 100,
              cachedTokens: 0,
              totalTokens: 300,
            },
            latencyMs: 42,
            modelId: req.modelId,
          };
        },
      };

      const router = new TorveModelRouter({
        db: env.db,
        catalog: env.catalog,
        transport,
        hub: env.hub,
      });

      const res = await router.generate({
        runId: "run-fallback",
        role: "browser_fast",
        preset: "eco",
        request: {
          messages: [{ role: "user", content: "Ping" }],
        },
      });

      expect(res.usedFallback).toBe(true);
      expect(res.text).toBe("Recovered via fallback");
      expect(calledModels).toEqual([
        DEFAULT_MODEL_PRESETS.eco.browser_fast.primary,
        DEFAULT_MODEL_PRESETS.eco.browser_fast.fallback,
      ]);
      expect(res.usageMetrics.costUsd).toBeGreaterThan(0);
    } finally {
      env.cleanup();
    }
  });

  test("accumulates cost and throws BudgetExceededError when cap is reached", async () => {
    const env = createTestEnv();
    try {
      env.db.setSettings({
        [MODEL_PRESETS_KEY]: JSON.stringify({
          ...DEFAULT_MODEL_PRESETS,
          maxBudgetUsd: 0.001,
        }),
      });

      const transport: LLMTransport = {
        async generate(req: LLMRequest): Promise<LLMResponse> {
          return {
            text: "Done",
            toolCalls: [],
            usage: {
              promptTokens: 10_000,
              completionTokens: 5_000,
              cachedTokens: 0,
              totalTokens: 15_000,
            },
            latencyMs: 10,
            modelId: req.modelId,
          };
        },
      };

      const router = new TorveModelRouter({
        db: env.db,
        catalog: env.catalog,
        transport,
        hub: env.hub,
      });

      // First call pushes total cost above $0.001 (10k * $0.5/1M + 5k * $1.5/1M = $0.0125)
      await router.generate({
        runId: "run-budget",
        role: "api_db",
        preset: "eco",
        request: {
          messages: [{ role: "user", content: "Check endpoint" }],
        },
      });

      const state = router.getRunCostState("run-budget");
      expect(state.totalCostUsd).toBeGreaterThan(0.001);
      expect(state.totalTokens).toBe(15_000);

      // Second call must throw BudgetExceededError before hitting transport
      await expect(
        router.generate({
          runId: "run-budget",
          role: "api_db",
          preset: "eco",
          request: {
            messages: [{ role: "user", content: "Check again" }],
          },
        })
      ).rejects.toThrow(BudgetExceededError);
    } finally {
      env.cleanup();
    }
  });

  test("runAgentLoop executes mock tools and completes cleanly", async () => {
    const env = createTestEnv();
    try {
      let step = 0;
      const transport: LLMTransport = {
        async generate(req: LLMRequest): Promise<LLMResponse> {
          step += 1;
          if (step === 1) {
            return {
              text: "Clicking login",
              toolCalls: [
                {
                  toolCallId: "call-1",
                  toolName: "mock_click",
                  args: { target: "login-btn" },
                },
              ],
              usage: {
                promptTokens: 100,
                completionTokens: 50,
                cachedTokens: 0,
                totalTokens: 150,
              },
              latencyMs: 5,
              modelId: req.modelId,
            };
          }
          return {
            text: "All assertions passed",
            toolCalls: [],
            usage: {
              promptTokens: 120,
              completionTokens: 40,
              cachedTokens: 0,
              totalTokens: 160,
            },
            latencyMs: 5,
            modelId: req.modelId,
          };
        },
      };

      const router = new TorveModelRouter({
        db: env.db,
        catalog: env.catalog,
        transport,
        hub: env.hub,
      });

      let clickedTarget = "";
      const result = await runAgentLoop({
        runId: "run-loop-ok",
        agentId: "agent-1",
        agentName: "Browser Scout",
        color: "#10b981",
        role: "browser_fast",
        preset: "eco",
        systemPrompt: "Test login flow.",
        initialPrompt: "Click login and verify.",
        tools: [
          {
            name: "mock_click",
            description: "Click a UI element",
            parameters: z.object({ target: z.string() }),
            execute: async (args) => {
              clickedTarget = args.target;
              return { ok: true, clicked: args.target };
            },
          },
        ],
        router,
        hub: env.hub,
        db: env.db,
        maxTurns: 5,
      });

      expect(clickedTarget).toBe("login-btn");
      expect(result.status).toBe("completed");
      expect(result.output).toBe("All assertions passed");
      expect(result.turnsUsed).toBe(2);
      expect(result.usage.totalTokens).toBe(310);
    } finally {
      env.cleanup();
    }
  });

  test("runAgentLoop returns blocked when maxTurns is reached", async () => {
    const env = createTestEnv();
    try {
      const transport: LLMTransport = {
        async generate(req: LLMRequest): Promise<LLMResponse> {
          return {
            text: "Still clicking",
            toolCalls: [
              {
                toolCallId: `loop-${Math.random()}`,
                toolName: "noop",
                args: {},
              },
            ],
            usage: {
              promptTokens: 50,
              completionTokens: 20,
              cachedTokens: 0,
              totalTokens: 70,
            },
            latencyMs: 2,
            modelId: req.modelId,
          };
        },
      };

      const router = new TorveModelRouter({
        db: env.db,
        catalog: env.catalog,
        transport,
      });

      const result = await runAgentLoop({
        runId: "run-max-turns",
        agentId: "agent-2",
        agentName: "Loop Agent",
        color: "#f59e0b",
        role: "browser_fast",
        preset: "eco",
        systemPrompt: "Loop forever.",
        initialPrompt: "Go.",
        tools: [
          {
            name: "noop",
            description: "No-op tool",
            parameters: z.object({}),
            execute: async () => ({ ok: true }),
          },
        ],
        router,
        maxTurns: 3,
      });

      expect(result.status).toBe("blocked");
      expect(result.reason).toBe("max_turns_reached");
      expect(result.turnsUsed).toBe(3);
    } finally {
      env.cleanup();
    }
  });

  test("runAgentLoop aborts immediately when AbortSignal fires", async () => {
    const env = createTestEnv();
    try {
      const controller = new AbortController();
      controller.abort();

      let transportCalls = 0;
      const transport: LLMTransport = {
        async generate(req: LLMRequest): Promise<LLMResponse> {
          transportCalls += 1;
          return {
            text: "Should never run",
            toolCalls: [],
            usage: {
              promptTokens: 1,
              completionTokens: 1,
              cachedTokens: 0,
              totalTokens: 2,
            },
            latencyMs: 1,
            modelId: req.modelId,
          };
        },
      };

      const router = new TorveModelRouter({
        db: env.db,
        catalog: env.catalog,
        transport,
      });

      const result = await runAgentLoop({
        runId: "run-abort",
        agentId: "agent-3",
        agentName: "Abort Agent",
        color: "#ef4444",
        role: "browser_fast",
        preset: "eco",
        systemPrompt: "Wait.",
        initialPrompt: "Start.",
        tools: [],
        router,
        signal: controller.signal,
      });

      expect(result.status).toBe("aborted");
      expect(result.turnsUsed).toBe(0);
      expect(transportCalls).toBe(0);
    } finally {
      env.cleanup();
    }
  });
});
