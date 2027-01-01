import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { runAgentLoop, type AgentTool } from "../llm/agent-loop";
import { safeParseJsonArray, type SubAgentContext, type SubAgentExecutor, type SubAgentResult } from "./types";

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  ".turbo",
  "coverage",
  "target",
  ".torve-qa",
]);

function safeResolveInsideRepo(repoRoot: string, relPath = "."): string | null {
  const root = resolve(repoRoot);
  const target = resolve(root, relPath);
  if (target === root || target.startsWith(root + sep)) {
    return target;
  }
  return null;
}

function listFilesRecursive(
  baseDir: string,
  repoRoot: string,
  pattern?: string,
  maxFiles = 200
): string[] {
  const out: string[] = [];
  const stack: string[] = [baseDir];
  const needle = pattern?.trim().toLowerCase();

  while (stack.length > 0 && out.length < maxFiles) {
    const current = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (out.length >= maxFiles) break;
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) {
          stack.push(join(current, entry.name));
        }
      } else if (entry.isFile()) {
        const rel = relative(repoRoot, join(current, entry.name)).replace(
          /\\/g,
          "/"
        );
        if (!needle || rel.toLowerCase().includes(needle)) {
          out.push(rel);
        }
      }
    }
  }
  return out;
}

const VerdictSchema = z.object({
  status: z.enum(["pass", "partial", "fail", "blocked"]),
  actual: z.string().min(1),
  severity: z.enum(["critical", "high", "medium", "low"]).optional(),
  citedFiles: z
    .array(
      z.object({
        path: z.string(),
        lines: z.string(),
        note: z.string(),
      })
    )
    .default([]),
});

export class RequirementsAuditorAgent implements SubAgentExecutor {
  readonly agentType = "requirements_auditor" as const;

  async execute(ctx: SubAgentContext): Promise<SubAgentResult> {
    const start = Date.now();
    const repoPath = ctx.config.repoPath?.trim();

    if (!repoPath || !existsSync(repoPath)) {
      return {
        status: "blocked",
        actual: "No local repoPath provided for code-level requirements audit.",
        evidenceIds: [],
        durationMs: Date.now() - start,
      };
    }

    let capturedVerdict: z.infer<typeof VerdictSchema> | null = null;
    const evidenceIds: string[] = [];

    const tools: AgentTool<any>[] = [
      {
        name: "repo_list_files",
        description: "List files inside the repository (optional subPath and substring pattern).",
        parameters: z.object({
          subPath: z.string().optional(),
          pattern: z.string().optional(),
        }),
        execute: async (args: { subPath?: string; pattern?: string }) => {
          const target = safeResolveInsideRepo(repoPath, args.subPath ?? ".");
          if (!target) {
            return { ok: false, error: "Path traversal outside repository denied." };
          }
          const files = listFilesRecursive(target, repoPath, args.pattern, 150);
          return { ok: true, count: files.length, files };
        },
      },
      {
        name: "repo_search_text",
        description: "Search for a text query across repository source files.",
        parameters: z.object({
          query: z.string().min(1),
          maxMatches: z.number().int().min(1).max(50).optional(),
        }),
        execute: async (args: { query: string; maxMatches?: number }) => {
          const maxMatches = args.maxMatches ?? 25;
          const needle = args.query.toLowerCase();
          const files = listFilesRecursive(repoPath, repoPath, undefined, 400);
          const matches: Array<{ path: string; line: number; text: string }> = [];

          for (const rel of files) {
            if (matches.length >= maxMatches) break;
            if (!/\.(ts|tsx|js|jsx|mjs|cjs|json|sql|prisma|md|py|rs|toml)$/i.test(rel)) {
              continue;
            }
            const abs = safeResolveInsideRepo(repoPath, rel);
            if (!abs) continue;
            try {
              const content = readFileSync(abs, "utf8");
              if (content.length > 200_000) continue;
              const lines = content.split(/\r?\n/);
              for (let i = 0; i < lines.length; i++) {
                if (lines[i].toLowerCase().includes(needle)) {
                  matches.push({
                    path: rel,
                    line: i + 1,
                    text: lines[i].trim().slice(0, 140),
                  });
                  if (matches.length >= maxMatches) break;
                }
              }
            } catch {
              // skip unreadable
            }
          }
          return { ok: true, query: args.query, matches };
        },
      },
      {
        name: "repo_read_file",
        description: "Read a slice of lines from a file inside the repository.",
        parameters: z.object({
          relativePath: z.string().min(1),
          startLine: z.number().int().min(1).optional(),
          endLine: z.number().int().min(1).optional(),
        }),
        execute: async (args: {
          relativePath: string;
          startLine?: number;
          endLine?: number;
        }) => {
          const abs = safeResolveInsideRepo(repoPath, args.relativePath);
          if (!abs) {
            return { ok: false, error: "Path traversal outside repository denied." };
          }
          if (!existsSync(abs)) {
            return { ok: false, error: `File not found: ${args.relativePath}` };
          }
          const lines = readFileSync(abs, "utf8").split(/\r?\n/);
          const startLine = Math.max(1, args.startLine ?? 1);
          const endLine = Math.min(lines.length, args.endLine ?? startLine + 120);
          return {
            ok: true,
            path: args.relativePath,
            totalLines: lines.length,
            startLine,
            endLine,
            content: lines
              .slice(startLine - 1, endLine)
              .map((l, idx) => `${startLine + idx}: ${l}`)
              .join("\n"),
          };
        },
      },
      {
        name: "submit_audit_verdict",
        description: "Submit the final requirement audit verdict with cited file/line proof.",
        parameters: VerdictSchema,
        execute: async (args: z.infer<typeof VerdictSchema>) => {
          capturedVerdict = args;
          return { ok: true, accepted: true };
        },
      },
    ];

    const steps = safeParseJsonArray(ctx.testCase.steps_json);
    const reqIds = safeParseJsonArray(ctx.testCase.requirement_ids_json);

    const loopRes = await runAgentLoop({
      runId: ctx.runId,
      agentId: ctx.agentId,
      agentName: ctx.agentName,
      color: ctx.color,
      role: "code_audit",
      preset: ctx.config.modelPreset,
      systemPrompt:
        "You are Torve QA's Requirements Auditor. Inspect the repository using the read-only tools and call submit_audit_verdict with exact file/line citations.",
      initialPrompt: [
        `Test Case: ${ctx.testCase.code} — ${ctx.testCase.title}`,
        `Requirement IDs: ${reqIds.join(", ") || "none"}`,
        `Target Route/Hint: ${ctx.testCase.target_route ?? "n/a"}`,
        `Steps:\n${steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}`,
        `Expected: ${ctx.testCase.expected}`,
        `Call submit_audit_verdict when ready.`,
      ].join("\n\n"),
      tools,
      router: ctx.router,
      hub: ctx.hub,
      db: ctx.db,
      maxTurns: 10,
      signal: ctx.signal,
    });

    if (loopRes.status === "aborted") {
      return {
        status: "blocked",
        actual: "Requirements audit aborted.",
        evidenceIds,
        durationMs: Date.now() - start,
      };
    }

    const finalVerdict = capturedVerdict as z.infer<typeof VerdictSchema> | null;
    if (finalVerdict) {
      if (finalVerdict.citedFiles.length > 0 || finalVerdict.status === "fail" || finalVerdict.status === "partial") {
        const ev = ctx.evidenceStore.saveJsonArtifact({
          runId: ctx.runId,
          testCaseId: ctx.testCase.id,
          type: "code_proof",
          label: `${ctx.testCase.code}_code_proof`,
          data: {
            testCaseCode: ctx.testCase.code,
            status: finalVerdict.status,
            actual: finalVerdict.actual,
            citedFiles: finalVerdict.citedFiles,
          },
        });
        evidenceIds.push(ev.id);
      }

      return {
        status: finalVerdict.status,
        actual: finalVerdict.actual,
        severity: finalVerdict.severity,
        evidenceIds,
        durationMs: Date.now() - start,
      };
    }

    return {
      status: "blocked",
      actual:
        loopRes.output ||
        `Requirements auditor finished without submitting a verdict (${loopRes.reason ?? "unknown"}).`,
      evidenceIds,
      durationMs: Date.now() - start,
    };
  }
}
