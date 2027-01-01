import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { z } from "zod";
import { runAgentLoop, type AgentTool } from "../llm/agent-loop";
import {
  execCliCommand,
  parseBaseCommand,
  type CliExecResult,
} from "../tools/cli-sandbox";
import {
  safeParseJsonArray,
  type SubAgentContext,
  type SubAgentExecutor,
  type SubAgentResult,
} from "./types";

const CliVerdictSchema = z.object({
  status: z.enum(["pass", "partial", "fail", "blocked"]),
  actual: z.string().min(1),
  severity: z.enum(["critical", "high", "medium", "low"]).optional(),
  reproSteps: z.array(z.string()).default([]),
});

const DESTRUCTIVE_CLI_FLAGS = /\b(rm|delete|drop|destroy|purge|uninstall|format|wipe|--force-delete)\b/i;

function safeInsideTempDir(tmpRoot: string, relPath: string): string | null {
  const root = resolve(tmpRoot);
  const target = resolve(root, relPath);
  if (target === root || target.startsWith(root + sep)) {
    return target;
  }
  return null;
}

export class CliRunnerAgent implements SubAgentExecutor {
  readonly agentType = "cli_runner" as const;

  async execute(ctx: SubAgentContext): Promise<SubAgentResult> {
    const start = Date.now();
    const rawCommand = ctx.config.cliCommand?.trim();

    if (!rawCommand) {
      return {
        status: "blocked",
        actual: "No cliCommand provided in AuditConfig for CLI testing.",
        evidenceIds: [],
        durationMs: Date.now() - start,
      };
    }

    const baseTokens = parseBaseCommand(rawCommand);
    if (baseTokens.length === 0) {
      return {
        status: "blocked",
        actual: "cliCommand could not be parsed into executable tokens.",
        evidenceIds: [],
        durationMs: Date.now() - start,
      };
    }

    const tmpDir = mkdtempSync(join(tmpdir(), `torve-qa-cli-${ctx.runId}-`));
    const transcript: CliExecResult[] = [];
    let capturedVerdict: z.infer<typeof CliVerdictSchema> | null = null;

    ctx.hub.broadcast({
      type: "agent:spawned",
      timestamp: new Date().toISOString(),
      payload: {
        runId: ctx.runId,
        agentId: ctx.agentId,
        agentName: ctx.agentName || "CLI-Runner",
        agentType: "cli_runner",
        color: ctx.color || "#2DD4BF",
        url: rawCommand,
      },
    });

    try {
      // Zero-LLM Baseline Probes
      const baselineArgs = [
        ["--help"],
        ["--version"],
        ["--torve-unknown-flag-999"],
      ];
      for (const args of baselineArgs) {
        if (ctx.signal.aborted) break;
        const res = await execCliCommand({
          commandTokens: baseTokens,
          args,
          cwd: tmpDir,
          timeoutMs: 10_000,
          signal: ctx.signal,
        });
        transcript.push(res);
      }

      const tools: AgentTool<any>[] = [
        {
          name: "cli_exec",
          description: "Execute subcommands/flags against the target CLI inside the isolated temp directory.",
          parameters: z.object({
            args: z.array(z.string()).default([]),
            stdin: z.string().optional(),
            timeoutMs: z.number().int().min(200).max(30_000).optional(),
          }),
          execute: async (args: {
            args: string[];
            stdin?: string;
            timeoutMs?: number;
          }) => {
            if (
              ctx.config.executionMode === "prod_safe" &&
              args.args.some((a) => DESTRUCTIVE_CLI_FLAGS.test(a))
            ) {
              return {
                ok: false,
                error: "Blocked by prod_safe policy (destructive CLI flag).",
              };
            }
            const res = await execCliCommand({
              commandTokens: baseTokens,
              args: args.args,
              cwd: tmpDir,
              stdin: args.stdin,
              timeoutMs: args.timeoutMs ?? 15_000,
              signal: ctx.signal,
            });
            transcript.push(res);
            ctx.hub.broadcast({
              type: "agent:action",
              timestamp: new Date().toISOString(),
              payload: {
                runId: ctx.runId,
                agentId: ctx.agentId,
                action: "cli_exec",
                target: args.args.join(" ").slice(0, 80),
                detail: `exit=${res.exitCode} timedOut=${res.timedOut} (${res.durationMs}ms)`,
              },
            });
            return res;
          },
        },
        {
          name: "cli_write_temp_file",
          description: "Write a file strictly inside the isolated temp directory.",
          parameters: z.object({
            relativePath: z.string().min(1),
            content: z.string(),
          }),
          execute: async (args: { relativePath: string; content: string }) => {
            const abs = safeInsideTempDir(tmpDir, args.relativePath);
            if (!abs) {
              return { ok: false, error: "Path traversal outside temp dir denied." };
            }
            mkdirSync(dirname(abs), { recursive: true });
            writeFileSync(abs, args.content, "utf8");
            return { ok: true, relativePath: args.relativePath };
          },
        },
        {
          name: "cli_read_temp_file",
          description: "Read a file strictly inside the isolated temp directory.",
          parameters: z.object({
            relativePath: z.string().min(1),
          }),
          execute: async (args: { relativePath: string }) => {
            const abs = safeInsideTempDir(tmpDir, args.relativePath);
            if (!abs) {
              return { ok: false, error: "Path traversal outside temp dir denied." };
            }
            if (!existsSync(abs)) {
              return { ok: false, error: `File not found: ${args.relativePath}` };
            }
            return {
              ok: true,
              relativePath: args.relativePath,
              content: readFileSync(abs, "utf8").slice(0, 16_384),
            };
          },
        },
        {
          name: "submit_cli_verdict",
          description: "Submit the final QA verdict for this CLI test case.",
          parameters: CliVerdictSchema,
          execute: async (args: z.infer<typeof CliVerdictSchema>) => {
            capturedVerdict = args;
            return { ok: true, accepted: true };
          },
        },
      ];

      const steps = safeParseJsonArray(ctx.testCase.steps_json);
      const baselineSummary = transcript
        .map(
          (t) =>
            `$ ${t.command} -> exit=${t.exitCode}, timedOut=${t.timedOut}, stdout=${JSON.stringify(
              t.stdout.slice(0, 200)
            )}`
        )
        .join("\n");

      const loopRes = await runAgentLoop({
        runId: ctx.runId,
        agentId: ctx.agentId,
        agentName: ctx.agentName || "CLI-Runner",
        color: ctx.color || "#2DD4BF",
        role: "api_db",
        preset: ctx.config.modelPreset,
        systemPrompt:
          "You are Torve QA's Isolated CLI Test Runner. Use cli_exec, cli_write_temp_file, and cli_read_temp_file inside the sandboxed temp workspace, then call submit_cli_verdict.",
        initialPrompt: [
          `Target CLI: ${rawCommand}`,
          `Execution Mode: ${ctx.config.executionMode}`,
          `Test Case: ${ctx.testCase.code} — ${ctx.testCase.title}`,
          `Baseline Probes:\n${baselineSummary}`,
          `Steps:\n${steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}`,
          `Expected: ${ctx.testCase.expected}`,
        ].join("\n\n"),
        tools,
        router: ctx.router,
        hub: ctx.hub,
        db: ctx.db,
        maxTurns: 10,
        signal: ctx.signal,
      });

      const ev = ctx.evidenceStore.saveJsonArtifact({
        runId: ctx.runId,
        testCaseId: ctx.testCase.id,
        type: "cli_transcript",
        label: `${ctx.testCase.code}_cli_transcript`,
        data: {
          baseCommand: rawCommand,
          executionMode: ctx.config.executionMode,
          commandCount: transcript.length,
          transcript,
        },
      });

      const finalVerdict = capturedVerdict as z.infer<
        typeof CliVerdictSchema
      > | null;
      if (finalVerdict) {
        return {
          status: finalVerdict.status,
          actual: finalVerdict.actual,
          severity: finalVerdict.severity,
          reproSteps: finalVerdict.reproSteps,
          evidenceIds: [ev.id],
          durationMs: Date.now() - start,
        };
      }

      return {
        status: "blocked",
        actual: `CLI test ended without submit_cli_verdict (${loopRes.reason ?? "unknown"}). Ran ${transcript.length} command(s).`,
        evidenceIds: [ev.id],
        durationMs: Date.now() - start,
      };
    } finally {
      try {
        rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // ignore Windows temp lock
      }

      const ts = new Date().toISOString();
      ctx.hub.broadcast({
        type: "agent:closed",
        timestamp: ts,
        payload: {
          runId: ctx.runId,
          sessionId: ctx.agentId,
          agentId: ctx.agentId,
          reason: "completed",
          timestamp: ts,
        },
      });
    }
  }
}
