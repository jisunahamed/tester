import type { LLMContentPart, LLMMessage } from "./transport";

export interface CompactionOptions {
  keepFullTurns?: number;
  contextLength?: number;
  emergencyThresholdRatio?: number;
}

export interface CompactionResult {
  messages: LLMMessage[];
  estimatedTokensBefore: number;
  estimatedTokensAfter: number;
  compressedTurns: number;
  imagesStripped: number;
}

/**
 * Fast heuristic token estimator (~4 chars per token for text,
 * fixed image overhead for base64 payloads).
 */
export function estimateMessageTokens(messages: LLMMessage[]): number {
  let chars = 0;
  let imagePenalty = 0;

  for (const msg of messages) {
    if (msg.role === "system") {
      chars += msg.content.length;
    } else if (msg.role === "user") {
      if (typeof msg.content === "string") {
        chars += msg.content.length;
      } else {
        for (const part of msg.content) {
          if (part.type === "text") {
            chars += part.text.length;
          } else if (part.type === "image") {
            // Count raw base64 length lightly + typical vision token cost
            chars += Math.min(part.image.length, 4000);
            imagePenalty += 250;
          }
        }
      }
    } else if (msg.role === "assistant") {
      chars += msg.content.length;
      if (msg.toolCalls) {
        chars += JSON.stringify(msg.toolCalls).length;
      }
    } else if (msg.role === "tool") {
      for (const r of msg.results) {
        const serialized =
          typeof r.result === "string"
            ? r.result
            : JSON.stringify(r.result ?? {});
        chars += serialized.length;
      }
    }
  }

  return Math.ceil(chars / 4) + imagePenalty;
}

function summarizeArgs(args: Record<string, unknown>): string {
  const entries = Object.entries(args);
  if (entries.length === 0) return "";
  return entries
    .slice(0, 3)
    .map(([k, v]) => {
      const val =
        typeof v === "string"
          ? v.length > 32
            ? `${v.slice(0, 29)}...`
            : v
          : JSON.stringify(v);
      return `${k}=${val}`;
    })
    .join(", ");
}

function summarizeToolResult(
  turnNumber: number,
  toolName: string,
  result: unknown,
  args?: Record<string, unknown>
): string {
  const argPreview = args ? summarizeArgs(args) : "";
  const callSig = argPreview ? `${toolName}(${argPreview})` : toolName;

  if (result && typeof result === "object") {
    const obj = result as Record<string, unknown>;
    const okPart =
      typeof obj.ok === "boolean"
        ? obj.ok
          ? "ok"
          : `err:${String(obj.error ?? "failed").slice(0, 40)}`
        : typeof obj.status !== "undefined"
          ? `status=${String(obj.status)}`
          : "ok";
    const extras: string[] = [];
    if (typeof obj.url === "string") {
      extras.push(`url=${obj.url.slice(0, 60)}`);
    }
    if (obj.dom !== undefined || obj.snapshot !== undefined || obj.html !== undefined) {
      extras.push("dom_pruned");
    }
    if (obj.screenshot !== undefined || obj.image !== undefined || obj.dataBase64 !== undefined) {
      extras.push("screenshot_omitted");
    }
    const suffix = extras.length > 0 ? ` | ${extras.join(" | ")}` : "";
    return `[Turn ${turnNumber}] ${callSig} -> ${okPart}${suffix}`;
  }

  const text = String(result ?? "");
  const compact = text.replace(/\s+/g, " ").trim().slice(0, 80);
  return `[Turn ${turnNumber}] ${callSig} -> ${compact || "ok"}`;
}

function stripImagesFromParts(
  parts: LLMContentPart[],
  turnNumber: number
): { parts: LLMContentPart[]; stripped: number } {
  let stripped = 0;
  const next: LLMContentPart[] = parts.map((part) => {
    if (part.type === "image") {
      stripped += 1;
      return {
        type: "text",
        text: `[Screenshot omitted — analyzed in turn ${turnNumber}]`,
      };
    }
    return part;
  });
  return { parts: next, stripped };
}

export class ContextCompactor {
  compact(
    messages: LLMMessage[],
    options: CompactionOptions = {}
  ): CompactionResult {
    const keepFullTurns = options.keepFullTurns ?? 2;
    const contextLength = options.contextLength ?? 128_000;
    const thresholdRatio = options.emergencyThresholdRatio ?? 0.75;
    const tokenBudget = Math.floor(contextLength * thresholdRatio);

    const estimatedTokensBefore = estimateMessageTokens(messages);

    // Map toolCallId -> args from assistant messages for crisp summaries
    const callArgsById = new Map<string, Record<string, unknown>>();
    for (const msg of messages) {
      if (msg.role === "assistant" && msg.toolCalls) {
        for (const tc of msg.toolCalls) {
          callArgsById.set(tc.toolCallId, tc.args);
        }
      }
    }

    // Identify turn boundaries: each assistant message marks a turn,
    // and any following tool/user messages belong to that turn until the next assistant message.
    const assistantIndices: number[] = [];
    messages.forEach((msg, idx) => {
      if (msg.role === "assistant") {
        assistantIndices.push(idx);
      }
    });

    const totalTurns = assistantIndices.length;
    const cutoffTurnIdx = Math.max(0, totalTurns - keepFullTurns);
    const keepFromMessageIdx =
      totalTurns > keepFullTurns ? assistantIndices[cutoffTurnIdx] : 0;

    let imagesStripped = 0;
    let compressedTurns = 0;
    let currentTurn = 0;

    const compacted: LLMMessage[] = messages.map((msg, idx) => {
      if (msg.role === "assistant") {
        currentTurn += 1;
      }

      if (msg.role === "system") {
        return msg;
      }

      const isOld = idx < keepFromMessageIdx;
      if (!isOld) {
        return msg;
      }

      if (msg.role === "user" && Array.isArray(msg.content)) {
        const res = stripImagesFromParts(msg.content, Math.max(1, currentTurn));
        imagesStripped += res.stripped;
        return { role: "user", content: res.parts };
      }

      if (msg.role === "tool") {
        compressedTurns += 1;
        return {
          role: "tool",
          results: msg.results.map((r) => ({
            toolCallId: r.toolCallId,
            toolName: r.toolName,
            result: summarizeToolResult(
              Math.max(1, currentTurn),
              r.toolName,
              r.result,
              callArgsById.get(r.toolCallId)
            ),
          })),
        };
      }

      return msg;
    });

    let finalMessages = compacted;
    let estimatedTokensAfter = estimateMessageTokens(finalMessages);

    // Emergency sliding-window compaction if still above 75% of model contextLength
    if (estimatedTokensAfter > tokenBudget && finalMessages.length > 4) {
      const systemMsgs = finalMessages.filter((m) => m.role === "system");
      const nonSystem = finalMessages.filter((m) => m.role !== "system");
      const initialUser =
        nonSystem.length > 0 && nonSystem[0].role === "user"
          ? [nonSystem[0]]
          : [];
      let tail = nonSystem.slice(initialUser.length);

      while (
        tail.length > 2 &&
        estimateMessageTokens([...systemMsgs, ...initialUser, ...tail]) >
          tokenBudget
      ) {
        tail = tail.slice(1);
        compressedTurns += 1;
      }

      const notice: LLMMessage = {
        role: "user",
        content: `[ContextCompactor: older history pruned to stay within ${Math.round(
          thresholdRatio * 100
        )}% of ${contextLength} token context window]`,
      };
      finalMessages = [...systemMsgs, ...initialUser, notice, ...tail];
      estimatedTokensAfter = estimateMessageTokens(finalMessages);
    }

    return {
      messages: finalMessages,
      estimatedTokensBefore,
      estimatedTokensAfter,
      compressedTurns,
      imagesStripped,
    };
  }
}
