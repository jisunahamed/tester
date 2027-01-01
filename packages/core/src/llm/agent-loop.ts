import type { ModelPreset, ModelRole, UsageMetrics } from "@torve-qa/shared";
import type { z } from "zod";
import type { DbContext } from "../db/client";
import type { WsHub } from "../ws/hub";
import { ContextCompactor } from "./context-compactor";
import type { TorveModelRouter } from "./router";
import type { LLMMessage, LLMToolDefinition } from "./transport";

export interface AgentTool<TArgs extends Record<string, unknown> = Record<string, unknown>> {
  name: string;
  description: string;
  parameters: z.ZodType<TArgs>;
  execute: (args: TArgs, signal?: AbortSignal) => Promise<unknown>;
}

export interface AgentLoopUsageSummary {
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  totalTokens: number;
  totalCostUsd: number;
  calls: UsageMetrics[];
}

export interface RunAgentLoopParams {
  runId: string;
  agentId: string;
  agentName: string;
  color: string;
  role: ModelRole;
  preset: ModelPreset;
  systemPrompt: string;
  initialPrompt: string;
  tools: AgentTool<any>[];
  router: TorveModelRouter;
  hub?: WsHub;
  db?: DbContext;
  maxTurns?: number;
  signal?: AbortSignal;
  keepFullTurns?: number;
  contextLength?: number;
  overrideModelId?: string;
}

export interface AgentLoopResult {
  status: "completed" | "aborted" | "blocked";
  output: string;
  reason?: string;
  turnsUsed: number;
  usage: AgentLoopUsageSummary;
}

function logAgentEvent(
  db: DbContext | undefined,
  params: {
    runId: string;
    agentId: string;
    agentName: string;
    color: string;
    eventType: string;
    payload: Record<string, unknown>;
  }
): void {
  if (!db) return;
  try {
    db.db
      .prepare(
        `INSERT INTO agent_events (run_id, agent_id, agent_name, color, event_type, payload_json, timestamp)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        params.runId,
        params.agentId,
        params.agentName,
        params.color,
        params.eventType,
        JSON.stringify(params.payload),
        new Date().toISOString()
      );
  } catch {
    // Do not crash loop if run row isn't inserted yet (e.g. standalone unit tests)
  }
}

export async function runAgentLoop(
  params: RunAgentLoopParams
): Promise<AgentLoopResult> {
  const maxTurns = params.maxTurns ?? 15;
  const keepFullTurns = params.keepFullTurns ?? 2;
  const compactor = new ContextCompactor();

  const usage: AgentLoopUsageSummary = {
    promptTokens: 0,
    completionTokens: 0,
    cachedTokens: 0,
    totalTokens: 0,
    totalCostUsd: 0,
    calls: [],
  };

  const toolMap = new Map<string, AgentTool<any>>();
  const toolDefs: LLMToolDefinition[] = [];
  for (const t of params.tools) {
    toolMap.set(t.name, t);
    toolDefs.push({
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    });
  }

  let messages: LLMMessage[] = [
    { role: "system", content: params.systemPrompt },
    { role: "user", content: params.initialPrompt },
  ];

  let turnsUsed = 0;

  while (turnsUsed < maxTurns) {
    if (params.signal?.aborted) {
      return {
        status: "aborted",
        output: "",
        reason: "abort_signal",
        turnsUsed,
        usage,
      };
    }

    turnsUsed += 1;

    const compacted = compactor.compact(messages, {
      keepFullTurns,
      contextLength: params.contextLength,
    });
    messages = compacted.messages;

    const response = await params.router.generate({
      runId: params.runId,
      role: params.role,
      preset: params.preset,
      overrideModelId: params.overrideModelId,
      request: {
        messages,
        tools: toolDefs.length > 0 ? toolDefs : undefined,
        signal: params.signal,
      },
    });

    usage.promptTokens += response.usageMetrics.promptTokens;
    usage.completionTokens += response.usageMetrics.completionTokens;
    usage.cachedTokens += response.usageMetrics.cachedTokens;
    usage.totalTokens += response.usageMetrics.totalTokens;
    usage.totalCostUsd = Number(
      (usage.totalCostUsd + response.usageMetrics.costUsd).toFixed(8)
    );
    usage.calls.push(response.usageMetrics);

    if (params.signal?.aborted) {
      return {
        status: "aborted",
        output: "",
        reason: "abort_signal",
        turnsUsed,
        usage,
      };
    }

    // No tool calls => final answer
    if (response.toolCalls.length === 0) {
      return {
        status: "completed",
        output: response.text,
        turnsUsed,
        usage,
      };
    }

    messages.push({
      role: "assistant",
      content: response.text,
      toolCalls: response.toolCalls,
    });

    const toolResults = [];
    for (const tc of response.toolCalls) {
      if (params.signal?.aborted) {
        return {
          status: "aborted",
          output: "",
          reason: "abort_signal",
          turnsUsed,
          usage,
        };
      }

      const impl = toolMap.get(tc.toolName);
      let result: unknown;
      if (!impl) {
        result = { ok: false, error: `Unknown tool: ${tc.toolName}` };
      } else {
        try {
          result = await impl.execute(tc.args, params.signal);
        } catch (err) {
          result = {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      }

      const detail =
        typeof result === "string"
          ? result.slice(0, 180)
          : JSON.stringify(result).slice(0, 180);

      params.hub?.broadcast({
        type: "agent:action",
        timestamp: new Date().toISOString(),
        payload: {
          runId: params.runId,
          agentId: params.agentId,
          action: tc.toolName,
          target: JSON.stringify(tc.args).slice(0, 120),
          detail,
        },
      });

      logAgentEvent(params.db, {
        runId: params.runId,
        agentId: params.agentId,
        agentName: params.agentName,
        color: params.color,
        eventType: "agent:action",
        payload: {
          toolName: tc.toolName,
          args: tc.args,
          resultPreview: detail,
          turn: turnsUsed,
        },
      });

      toolResults.push({
        toolCallId: tc.toolCallId,
        toolName: tc.toolName,
        result,
      });
    }

    messages.push({
      role: "tool",
      results: toolResults,
    });
  }

  return {
    status: "blocked",
    output: "",
    reason: "max_turns_reached",
    turnsUsed,
    usage,
  };
}
