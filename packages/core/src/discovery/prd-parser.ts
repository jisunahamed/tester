import { existsSync, readFileSync } from "node:fs";
import type { RequirementItem } from "@torve-qa/shared";

function normalizeLine(line: string): string {
  return line
    .replace(/^[-*+]\s+/, "")
    .replace(/^\d+[.)]\s+/, "")
    .replace(/^\[[ xX]\]\s+/, "")
    .replace(/^#+\s+/, "")
    .trim();
}

function extractFromJson(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    const items: string[] = [];
    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        if (typeof entry === "string" && entry.trim()) {
          items.push(entry.trim());
        } else if (entry && typeof entry === "object") {
          const obj = entry as Record<string, unknown>;
          const text = obj.text ?? obj.requirement ?? obj.title ?? obj.description;
          if (typeof text === "string" && text.trim()) {
            items.push(text.trim());
          }
        }
      }
    } else if (parsed && typeof parsed === "object") {
      const obj = parsed as Record<string, unknown>;
      const list = obj.requirements ?? obj.items ?? obj.userStories;
      if (Array.isArray(list)) {
        return extractFromJson(JSON.stringify(list));
      }
    }
    return items;
  } catch {
    return [];
  }
}

export function parsePrdText(raw: string): RequirementItem[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];

  const extracted: string[] = [];

  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    const fromJson = extractFromJson(trimmed);
    if (fromJson.length > 0) {
      return fromJson.slice(0, 60).map((text, idx) => ({
        id: `REQ_${String(idx + 1).padStart(2, "0")}`,
        text,
      }));
    }
  }

  const lines = trimmed.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("```") || line === "---") continue;

    const isBullet =
      /^[-*+]\s+/.test(line) ||
      /^\d+[.)]\s+/.test(line) ||
      /^\[[ xX]\]\s+/.test(line);
    const isStory = /^(as a|users? (can|should|must)|must |should |req[_-]?\d+)/i.test(
      line
    );
    const isSubHeading = /^#{2,4}\s+/.test(line);

    if (isBullet || isStory) {
      const clean = normalizeLine(line);
      if (clean.length >= 6) {
        extracted.push(clean);
      }
    } else if (isSubHeading) {
      const clean = normalizeLine(line);
      if (
        clean.length >= 4 &&
        !/^(overview|introduction|requirements|summary|background|goals|non-goals)$/i.test(
          clean
        )
      ) {
        extracted.push(clean);
      }
    }
  }

  // Fallback: if plain prose paragraph with no bullets, split by sentences
  if (extracted.length === 0) {
    const sentences = trimmed
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 10);
    extracted.push(...sentences.slice(0, 20));
  }

  const unique = Array.from(new Set(extracted)).slice(0, 60);
  return unique.map((text, idx) => ({
    id: `REQ_${String(idx + 1).padStart(2, "0")}`,
    text,
  }));
}

export function parsePrdInputs(
  prdText?: string,
  prdFilePath?: string
): RequirementItem[] {
  const chunks: string[] = [];

  if (prdText?.trim()) {
    chunks.push(prdText.trim());
  }

  if (prdFilePath?.trim() && existsSync(prdFilePath.trim())) {
    try {
      const content = readFileSync(prdFilePath.trim(), "utf8");
      if (content.trim()) {
        chunks.push(content.trim());
      }
    } catch {
      // Ignore unreadable PRD file path
    }
  }

  if (chunks.length === 0) return [];
  return parsePrdText(chunks.join("\n"));
}
