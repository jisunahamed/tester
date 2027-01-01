import { z } from "zod";
import {
  captureScreenshot,
  clickElement,
  createBrowserTools,
  navigate,
  typeElement,
} from "../browser/actions";
import { TraceRecorder } from "../browser/trace-recorder";
import {
  ActionCacheService,
  elementToCachedSelector,
  normalizeUrlPattern,
  type RecordedFlowStep,
} from "../cache";
import { runAgentLoop, type AgentTool } from "../llm/agent-loop";
import {
  safeParseJsonArray,
  type SubAgentContext,
  type SubAgentExecutor,
  type SubAgentResult,
} from "./types";

const BrowserVerdictSchema = z.object({
  status: z.enum(["pass", "partial", "fail", "blocked"]),
  actual: z.string().min(1),
  severity: z.enum(["critical", "high", "medium", "low"]).optional(),
  reproSteps: z.array(z.string()).default([]),
});

function resolveTargetUrl(baseUrl: string | undefined, targetRoute?: string | null): string {
  if (!targetRoute) return baseUrl ?? "about:blank";
  if (/^https?:\/\//i.test(targetRoute)) return targetRoute;
  if (!baseUrl) return targetRoute;
  const origin = baseUrl.replace(/\/+$/, "");
  const route = targetRoute.startsWith("/") ? targetRoute : `/${targetRoute}`;
  return `${origin}${route}`;
}

export class FunctionalBrowserAgent implements SubAgentExecutor {
  readonly agentType = "browser_functional" as const;

  async execute(ctx: SubAgentContext): Promise<SubAgentResult> {
    const start = Date.now();
    const evidenceIds: string[] = [];
    let capturedVerdict: z.infer<typeof BrowserVerdictSchema> | null = null;
    let finalStatus = "blocked";

    const actionCache = new ActionCacheService(ctx.db);
    const cacheEnabled = ctx.config.enableActionCache !== false;
    const traceMode = ctx.config.traceRecordingMode ?? "always";

    const session = await ctx.browserPool.createSession({
      runId: ctx.runId,
      agentId: ctx.agentId,
      agentName: ctx.agentName,
      color: ctx.color,
      enableScreencast: true,
    });

    const traceRecorder = new TraceRecorder(session.context, traceMode);
    await traceRecorder.start();

    // Persist compact cursor/action telemetry into agent_events for Step 9 Visual Timeline Replay
    session.onActionEvent = (evt) => {
      try {
        ctx.db.db
          .prepare(
            `INSERT INTO agent_events (run_id, agent_id, agent_name, color, event_type, payload_json, timestamp)
             VALUES (?, ?, ?, ?, 'agent:cursor', ?, ?)`
          )
          .run(
            ctx.runId,
            ctx.agentId,
            ctx.agentName,
            ctx.color,
            JSON.stringify({
              testCaseId: ctx.testCase.id,
              action: evt.action,
              url: evt.url,
              detail: evt.label,
              cursor: {
                x: evt.x,
                y: evt.y,
                action: evt.action,
                label: evt.label,
                targetRect: evt.targetRect,
              },
            }),
            new Date().toISOString()
          );
      } catch {
        // Do not interrupt browser action if DB write fails
      }
    };

    try {
      // 1. Try 0-Token Self-Healing Cached Flow Replay first!
      if (cacheEnabled) {
        const replay = await actionCache.tryReplayCachedFlow({
          session,
          config: ctx.config,
          testCase: ctx.testCase,
          hub: ctx.hub,
        });

        if (replay.replayed && replay.status === "pass") {
          finalStatus = "pass";
          try {
            ctx.db.db
              .prepare(
                `UPDATE test_cases SET cache_hit = 1, healed_count = ? WHERE id = ?`
              )
              .run(replay.healedCount, ctx.testCase.id);
          } catch {}

          ctx.hub.broadcast({
            type: "agent:action",
            timestamp: new Date().toISOString(),
            payload: {
              runId: ctx.runId,
              agentId: ctx.agentId,
              action: "cache_replay",
              target: ctx.testCase.code,
              detail: `⚡ 0-Token Cache Replay passed (${replay.stepsExecuted} steps, ${replay.healedCount} healed)`,
            },
          });

          const shot = await captureScreenshot(session, { quality: 75 }).catch(
            () => null
          );
          if (shot) {
            const ev = ctx.evidenceStore.saveScreenshot({
              runId: ctx.runId,
              testCaseId: ctx.testCase.id,
              bufferOrBase64: shot.dataBase64,
              label: `${ctx.testCase.code}_cached`,
              metadata: { url: session.page.url(), cacheHit: true },
            });
            evidenceIds.push(ev.id);
          }

          return {
            status: "pass",
            actual: `⚡ 0-Token Cache Replay passed (${replay.stepsExecuted} steps${
              replay.healedCount > 0 ? `, ${replay.healedCount} self-healed` : ""
            }).`,
            evidenceIds,
            durationMs: Date.now() - start,
          };
        }
      }

      const startUrl = resolveTargetUrl(
        ctx.config.targetUrl,
        ctx.testCase.target_route
      );

      // Track recorded steps + selectors during LLM run for future 0-token replays
      const recordedSteps: RecordedFlowStep[] = [];
      const pendingActionCacheSaves: Array<{
        url: string;
        actionType: "click" | "type" | "select";
        intent: string;
        selector: ReturnType<typeof elementToCachedSelector>;
      }> = [];

      const rawTools = createBrowserTools(session, ctx.runId, ctx.hub);
      const wrappedTools = rawTools.map((t) => {
        if (t.name === "browser_navigate") {
          return {
            ...t,
            execute: async (args: { url: string }) => {
              const res = await navigate(session, args.url, ctx.hub);
              if (res.ok) {
                recordedSteps.push({
                  kind: "navigate",
                  url: args.url,
                  intent: `navigate ${args.url}`,
                });
              }
              return res;
            },
          };
        }
        if (t.name === "browser_click") {
          return {
            ...t,
            execute: async (args: { index: number }) => {
              const preUrl = session.page.url();
              const el = session.lastElements.find((e) => e.index === args.index);
              const res = await clickElement(session, args.index, ctx.hub);
              if (res.ok && el) {
                const intent = el.text
                  ? `click ${el.text.slice(0, 40)}`
                  : `click ${el.selectorHint}`;
                recordedSteps.push({ kind: "click", intent });
                pendingActionCacheSaves.push({
                  url: preUrl,
                  actionType: "click",
                  intent,
                  selector: elementToCachedSelector(el),
                });
              }
              return res;
            },
          };
        }
        if (t.name === "browser_type") {
          return {
            ...t,
            execute: async (args: {
              index: number;
              text: string;
              clear?: boolean;
              pressEnter?: boolean;
            }) => {
              const preUrl = session.page.url();
              const el = session.lastElements.find((e) => e.index === args.index);
              const res = await typeElement(
                session,
                args.index,
                args.text,
                { clear: args.clear, pressEnter: args.pressEnter },
                ctx.hub
              );
              if (res.ok && el) {
                const intent = el.name
                  ? `type ${el.name}`
                  : el.placeholder
                    ? `type ${el.placeholder}`
                    : `type ${el.selectorHint}`;
                recordedSteps.push({ kind: "type", intent, value: args.text });
                pendingActionCacheSaves.push({
                  url: preUrl,
                  actionType: "type",
                  intent,
                  selector: elementToCachedSelector(el),
                });
              }
              return res;
            },
          };
        }
        return t;
      });

      // Credential-masked filler tool: real secret goes to DOM input, logs see [REDACTED]
      const fillCredTool: AgentTool<{
        index: number;
        role: string;
        field: "email" | "username" | "password";
      }> = {
        name: "browser_fill_credential",
        description:
          "Fill a stored test credential field into an input element without exposing secrets in logs.",
        parameters: z.object({
          index: z.number().int().positive(),
          role: z.string().min(1),
          field: z.enum(["email", "username", "password"]),
        }),
        execute: async (args) => {
          const cred = ctx.config.credentials.find(
            (c) => c.role.toLowerCase() === args.role.toLowerCase()
          );
          if (!cred) {
            return {
              ok: false,
              error: `No credential configured for role "${args.role}".`,
            };
          }
          const secret = cred[args.field];
          if (!secret) {
            return {
              ok: false,
              error: `Credential role "${args.role}" has no "${args.field}" value.`,
            };
          }
          const preUrl = session.page.url();
          const el = session.lastElements.find((e) => e.index === args.index);
          const res = await typeElement(
            session,
            args.index,
            secret,
            { clear: true },
            ctx.hub
          );
          if (res.ok && el) {
            const intent = `fill_cred ${args.role}.${args.field}`;
            recordedSteps.push({
              kind: "fill_credential",
              intent,
              role: args.role,
              field: args.field,
            });
            pendingActionCacheSaves.push({
              url: preUrl,
              actionType: "type",
              intent,
              selector: elementToCachedSelector(el),
            });
          }
          return {
            ok: res.ok,
            url: res.url,
            role: args.role,
            field: args.field,
            value: "[REDACTED]",
            error: res.error,
          };
        },
      };

      const verdictTool: AgentTool<any> = {
        name: "submit_test_verdict",
        description: "Submit the final QA verdict for this test case.",
        parameters: BrowserVerdictSchema,
        execute: async (args: z.infer<typeof BrowserVerdictSchema>) => {
          capturedVerdict = args;
          return { ok: true, accepted: true };
        },
      };

      const steps = safeParseJsonArray(ctx.testCase.steps_json);
      const credRoles = ctx.config.credentials.map((c) => c.role);

      await ctx.runController.waitIfPaused(ctx.signal);

      const loopRes = await runAgentLoop({
        runId: ctx.runId,
        agentId: ctx.agentId,
        agentName: ctx.agentName,
        color: ctx.color,
        role: "browser_fast",
        preset: ctx.config.modelPreset,
        systemPrompt: [
          "You are Torve QA's Functional Browser Agent.",
          "Use browser_navigate, browser_snapshot, browser_click, browser_type, and browser_fill_credential to verify the test case.",
          "Never ask for raw passwords; use browser_fill_credential(index, role, field) with available role names.",
          "When finished, ALWAYS call submit_test_verdict with an honest status, actual outcome, and reproSteps.",
        ].join(" "),
        initialPrompt: [
          `Test Case: ${ctx.testCase.code} — ${ctx.testCase.title}`,
          `Category: ${ctx.testCase.category}`,
          `Start URL: ${startUrl}`,
          `Available Credential Roles: ${credRoles.join(", ") || "none"}`,
          `Steps:\n${steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}`,
          `Expected: ${ctx.testCase.expected}`,
        ].join("\n\n"),
        tools: [...wrappedTools, fillCredTool, verdictTool],
        router: ctx.router,
        hub: ctx.hub,
        db: ctx.db,
        maxTurns: 14,
        keepFullTurns: 2,
        signal: ctx.signal,
      });

      const finalVerdict = capturedVerdict as z.infer<
        typeof BrowserVerdictSchema
      > | null;
      finalStatus = finalVerdict?.status ?? "blocked";

      // Save verified passing flow into Self-Healing Action Cache
      if (
        cacheEnabled &&
        finalVerdict?.status === "pass" &&
        recordedSteps.length > 0
      ) {
        for (const item of pendingActionCacheSaves) {
          actionCache.recordAction(item);
        }
        actionCache.saveFlow({
          projectName: ctx.config.projectName,
          testCaseCode: ctx.testCase.code,
          targetUrl: startUrl,
          steps: recordedSteps,
          assertions: {
            expectedFinalUrlPattern: normalizeUrlPattern(session.page.url()),
            maxConsoleErrors: 0,
            maxServerErrors: 0,
            allowErrors: ctx.testCase.category === "negative",
          },
        });
      }

      // Evidence Gatekeeper: ALWAYS capture a final screenshot
      const shot = await captureScreenshot(session, { quality: 75 }).catch(
        () => null
      );
      if (shot) {
        const ev = ctx.evidenceStore.saveScreenshot({
          runId: ctx.runId,
          testCaseId: ctx.testCase.id,
          bufferOrBase64: shot.dataBase64,
          label: `${ctx.testCase.code}_final`,
          metadata: { url: session.page.url() },
        });
        evidenceIds.push(ev.id);
      }

      const hasErrors =
        session.consoleErrors.length > 0 || session.networkErrors.length > 0;

      if (
        hasErrors ||
        finalVerdict?.status === "fail" ||
        finalVerdict?.status === "partial"
      ) {
        const dumpEv = ctx.evidenceStore.saveJsonArtifact({
          runId: ctx.runId,
          testCaseId: ctx.testCase.id,
          type: "network_console_dump",
          label: `${ctx.testCase.code}_telemetry`,
          data: {
            url: session.page.url(),
            consoleErrors: session.consoleErrors,
            consoleWarnings: session.consoleWarnings,
            networkErrors: session.networkErrors,
          },
        });
        evidenceIds.push(dumpEv.id);
      }

      if (finalVerdict) {
        return {
          status: finalVerdict.status,
          actual: finalVerdict.actual,
          severity: finalVerdict.severity,
          reproSteps: finalVerdict.reproSteps,
          evidenceIds,
          durationMs: Date.now() - start,
        };
      }

      if (loopRes.status === "aborted") {
        return {
          status: "blocked",
          actual: "Browser test aborted by operator.",
          evidenceIds,
          durationMs: Date.now() - start,
        };
      }

      return {
        status: "blocked",
        actual: `Agent stopped without calling submit_test_verdict (${loopRes.reason ?? "max_turns"}). Last URL: ${session.page.url()}`,
        evidenceIds,
        durationMs: Date.now() - start,
      };
    } finally {
      const traceEv = await traceRecorder.stopAndSave({
        runId: ctx.runId,
        testCaseId: ctx.testCase.id,
        evidenceStore: ctx.evidenceStore,
        status: finalStatus,
      });
      if (traceEv) {
        evidenceIds.push(traceEv.id);
      }
      await ctx.browserPool.closeSession(session.sessionId, "completed");
    }
  }
}
