import { describe, expect, test } from "bun:test";
import { ContextCompactor } from "../context-compactor";
import type { LLMMessage } from "../transport";

function makeFakeDom(turn: number): string {
  const nodes = Array.from({ length: 60 }, (_, i) =>
    `<div data-idx="${i}" class="row item-${turn}-${i}"><span>Button ${i}</span><input value="sample-${i}" /></div>`
  ).join("");
  return `<main data-url="/page-${turn}">${nodes}</main>`;
}

function makeFakeBase64Screenshot(turn: number): string {
  return `data:image/png;base64,${`A${turn}`.repeat(2500)}`;
}

describe("ContextCompactor", () => {
  test("compresses old turns, strips old base64 screenshots, preserves last 2 turns, and reduces tokens by >60%", () => {
    const messages: LLMMessage[] = [
      { role: "system", content: "You are a Torve QA browser agent." },
      { role: "user", content: "Verify the checkout flow on https://example.test." },
    ];

    for (let turn = 1; turn <= 10; turn++) {
      messages.push({
        role: "assistant",
        content: `Step ${turn}: inspecting page and clicking element ${turn}.`,
        toolCalls: [
          {
            toolCallId: `tc-${turn}`,
            toolName: "browser_click",
            args: { index: turn },
          },
        ],
      });
      messages.push({
        role: "tool",
        results: [
          {
            toolCallId: `tc-${turn}`,
            toolName: "browser_click",
            result: {
              ok: true,
              url: `/page-${turn}`,
              dom: makeFakeDom(turn),
            },
          },
        ],
      });
      messages.push({
        role: "user",
        content: [
          { type: "text", text: `Current viewport after turn ${turn}` },
          {
            type: "image",
            image: makeFakeBase64Screenshot(turn),
            mimeType: "image/png",
          },
        ],
      });
    }

    const compactor = new ContextCompactor();
    const result = compactor.compact(messages, { keepFullTurns: 2 });

    const reductionPct =
      ((result.estimatedTokensBefore - result.estimatedTokensAfter) /
        result.estimatedTokensBefore) *
      100;

    console.log(
      `[ContextCompactor] before=${result.estimatedTokensBefore} tokens, after=${result.estimatedTokensAfter} tokens, reduction=${reductionPct.toFixed(1)}%, compressedTurns=${result.compressedTurns}, imagesStripped=${result.imagesStripped}`
    );

    expect(reductionPct).toBeGreaterThan(60);
    expect(result.imagesStripped).toBe(8);
    expect(result.compressedTurns).toBe(8);

    // Verify turn 1 tool output is now a crisp 1-line summary
    const turn1Tool = result.messages.find(
      (m) => m.role === "tool" && m.results[0]?.toolCallId === "tc-1"
    );
    expect(turn1Tool?.role).toBe("tool");
    if (turn1Tool?.role === "tool") {
      expect(typeof turn1Tool.results[0].result).toBe("string");
      expect(String(turn1Tool.results[0].result)).toContain("[Turn 1] browser_click(index=1) -> ok");
      expect(String(turn1Tool.results[0].result)).toContain("dom_pruned");
    }

    // Verify turn 9 & 10 tool outputs remain intact with full DOM objects
    const turn9Tool = result.messages.find(
      (m) => m.role === "tool" && m.results[0]?.toolCallId === "tc-9"
    );
    const turn10Tool = result.messages.find(
      (m) => m.role === "tool" && m.results[0]?.toolCallId === "tc-10"
    );
    expect(turn9Tool?.role === "tool" && typeof turn9Tool.results[0].result === "object").toBe(true);
    expect(turn10Tool?.role === "tool" && typeof turn10Tool.results[0].result === "object").toBe(true);

    // Verify last 2 screenshots remain intact as image parts
    const imagePartsCount = result.messages.reduce((acc, m) => {
      if (m.role === "user" && Array.isArray(m.content)) {
        return acc + m.content.filter((p) => p.type === "image").length;
      }
      return acc;
    }, 0);
    expect(imagePartsCount).toBe(2);

    // Verify older image placeholder text exists
    const hasOmittedNotice = result.messages.some(
      (m) =>
        m.role === "user" &&
        Array.isArray(m.content) &&
        m.content.some(
          (p) =>
            p.type === "text" &&
            p.text.includes("[Screenshot omitted — analyzed in turn")
        )
    );
    expect(hasOmittedNotice).toBe(true);
  });
});
