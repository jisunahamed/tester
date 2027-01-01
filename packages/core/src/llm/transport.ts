import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import {
  generateObject,
  generateText,
  tool,
  type CoreMessage,
  type ToolSet,
} from "ai";
import type { z } from "zod";
import { normalizeBaseUrl } from "./torve-catalog";

export const DEFAULT_MAX_OUTPUT_TOKENS = 8192;
export const DEFAULT_TIMEOUT_MS = 180_000;
export const DEFAULT_MAX_RETRIES = 2;

export interface LLMTextPart {
  type: "text";
  text: string;
}

export interface LLMImagePart {
  type: "image";
  image: string; // base64 or data URL
  mimeType?: string;
}

export type LLMContentPart = LLMTextPart | LLMImagePart;

export interface LLMToolCall {
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
}

export interface LLMToolResultPart {
  toolCallId: string;
  toolName: string;
  result: unknown;
}

export type LLMMessage =
  | {
      role: "system";
      content: string;
    }
  | {
      role: "user";
      content: string | LLMContentPart[];
    }
  | {
      role: "assistant";
      content: string;
      toolCalls?: LLMToolCall[];
    }
  | {
      role: "tool";
      results: LLMToolResultPart[];
    };

export interface LLMToolDefinition {
  name: string;
  description: string;
  parameters: z.ZodTypeAny;
}

export interface LLMRequest {
  modelId: string;
  messages: LLMMessage[];
  tools?: LLMToolDefinition[];
  schema?: z.ZodTypeAny;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface LLMTokenUsage {
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  totalTokens: number;
}

export interface LLMResponse {
  text: string;
  toolCalls: LLMToolCall[];
  object?: unknown;
  usage: LLMTokenUsage;
  latencyMs: number;
  finishReason?: string;
  modelId: string;
}

export interface LLMTransport {
  generate(request: LLMRequest): Promise<LLMResponse>;
}

export interface VercelTorveTransportOptions {
  baseUrl: string;
  apiKey: string;
  maxRetries?: number;
  defaultTimeoutMs?: number;
  defaultMaxTokens?: number;
}

function isRetryableError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === "AbortError") return false;

  const status =
    (err as { statusCode?: number; status?: number }).statusCode ??
    (err as { statusCode?: number; status?: number }).status;
  if (typeof status === "number") {
    return status === 429 || (status >= 500 && status <= 599);
  }

  const msg = err.message.toLowerCase();
  return (
    msg.includes("429") ||
    msg.includes("rate limit") ||
    msg.includes("500") ||
    msg.includes("502") ||
    msg.includes("503") ||
    msg.includes("504") ||
    msg.includes("timeout") ||
    msg.includes("timed out") ||
    msg.includes("econnreset") ||
    msg.includes("fetch failed")
  );
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error("Aborted"));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason ?? new Error("Aborted"));
      },
      { once: true }
    );
  });
}

function mergeSignals(
  externalSignal: AbortSignal | undefined,
  timeoutMs: number
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`LLM request timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  const onAbort = () => {
    controller.abort(externalSignal?.reason ?? new Error("Aborted"));
  };
  externalSignal?.addEventListener("abort", onAbort, { once: true });

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener("abort", onAbort);
    },
  };
}

function toCoreMessages(messages: LLMMessage[]): CoreMessage[] {
  const out: CoreMessage[] = [];
  for (const msg of messages) {
    if (msg.role === "system") {
      out.push({ role: "system", content: msg.content });
    } else if (msg.role === "user") {
      if (typeof msg.content === "string") {
        out.push({ role: "user", content: msg.content });
      } else {
        out.push({
          role: "user",
          content: msg.content.map((part) => {
            if (part.type === "text") {
              return { type: "text" as const, text: part.text };
            }
            return {
              type: "image" as const,
              image: part.image,
              mimeType: part.mimeType,
            };
          }),
        });
      }
    } else if (msg.role === "assistant") {
      if (msg.toolCalls && msg.toolCalls.length > 0) {
        const parts: Array<
          | { type: "text"; text: string }
          | {
              type: "tool-call";
              toolCallId: string;
              toolName: string;
              args: Record<string, unknown>;
            }
        > = [];
        if (msg.content) {
          parts.push({ type: "text", text: msg.content });
        }
        for (const tc of msg.toolCalls) {
          parts.push({
            type: "tool-call",
            toolCallId: tc.toolCallId,
            toolName: tc.toolName,
            args: tc.args,
          });
        }
        out.push({ role: "assistant", content: parts });
      } else {
        out.push({ role: "assistant", content: msg.content });
      }
    } else if (msg.role === "tool") {
      out.push({
        role: "tool",
        content: msg.results.map((r) => ({
          type: "tool-result" as const,
          toolCallId: r.toolCallId,
          toolName: r.toolName,
          result: r.result,
        })),
      });
    }
  }
  return out;
}

function toToolSet(tools?: LLMToolDefinition[]): ToolSet | undefined {
  if (!tools || tools.length === 0) return undefined;
  const set: ToolSet = {};
  for (const def of tools) {
    set[def.name] = tool({
      description: def.description,
      parameters: def.parameters,
    });
  }
  return set;
}

export class VercelTorveTransport implements LLMTransport {
  private readonly provider: ReturnType<typeof createOpenAICompatible>;
  private readonly maxRetries: number;
  private readonly defaultTimeoutMs: number;
  private readonly defaultMaxTokens: number;

  constructor(options: VercelTorveTransportOptions) {
    this.provider = createOpenAICompatible({
      name: "torve",
      baseURL: normalizeBaseUrl(options.baseUrl),
      apiKey: options.apiKey,
    });
    this.maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.defaultMaxTokens = options.defaultMaxTokens ?? DEFAULT_MAX_OUTPUT_TOKENS;
  }

  async generate(request: LLMRequest): Promise<LLMResponse> {
    const maxTokens = request.maxTokens ?? this.defaultMaxTokens;
    const timeoutMs = request.timeoutMs ?? this.defaultTimeoutMs;
    const coreMessages = toCoreMessages(request.messages);
    const model = this.provider(request.modelId);

    let lastError: unknown;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      if (request.signal?.aborted) {
        throw request.signal.reason ?? new Error("Request aborted");
      }

      const start = Date.now();
      const { signal, cleanup } = mergeSignals(request.signal, timeoutMs);

      try {
        if (request.schema) {
          const result = await generateObject({
            model,
            messages: coreMessages,
            schema: request.schema,
            temperature: request.temperature,
            maxTokens,
            abortSignal: signal,
          });
          const promptTokens = result.usage.promptTokens || 0;
          const completionTokens = result.usage.completionTokens || 0;
          return {
            text: JSON.stringify(result.object),
            toolCalls: [],
            object: result.object,
            usage: {
              promptTokens,
              completionTokens,
              cachedTokens: 0,
              totalTokens: result.usage.totalTokens || promptTokens + completionTokens,
            },
            latencyMs: Date.now() - start,
            finishReason: result.finishReason,
            modelId: request.modelId,
          };
        }

        const result = await generateText({
          model,
          messages: coreMessages,
          tools: toToolSet(request.tools),
          temperature: request.temperature,
          maxTokens,
          abortSignal: signal,
        });

        const promptTokens = result.usage.promptTokens || 0;
        const completionTokens = result.usage.completionTokens || 0;
        const toolCalls: LLMToolCall[] = (result.toolCalls ?? []).map((tc) => ({
          toolCallId: tc.toolCallId,
          toolName: tc.toolName,
          args: (tc.args ?? {}) as Record<string, unknown>,
        }));

        return {
          text: result.text ?? "",
          toolCalls,
          usage: {
            promptTokens,
            completionTokens,
            cachedTokens: 0,
            totalTokens: result.usage.totalTokens || promptTokens + completionTokens,
          },
          latencyMs: Date.now() - start,
          finishReason: result.finishReason,
          modelId: request.modelId,
        };
      } catch (err) {
        lastError = err;
        if (
          attempt >= this.maxRetries ||
          request.signal?.aborted ||
          !isRetryableError(err)
        ) {
          throw err;
        }
        const backoffMs = 400 * 2 ** attempt;
        await sleep(backoffMs, request.signal);
      } finally {
        cleanup();
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error("LLM request failed after retries");
  }
}
