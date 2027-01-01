import { runApiFuzzSuite } from "../tools/api-fuzzer-engine";
import type { SubAgentContext, SubAgentExecutor, SubAgentResult } from "./types";

export class ApiFuzzerAgent implements SubAgentExecutor {
  readonly agentType = "api_fuzzer" as const;

  async execute(ctx: SubAgentContext): Promise<SubAgentResult> {
    const start = Date.now();
    const baseUrl = ctx.config.targetUrl?.trim();

    if (!baseUrl) {
      return {
        status: "blocked",
        actual: "No targetUrl configured for API fuzzing.",
        evidenceIds: [],
        durationMs: Date.now() - start,
      };
    }

    ctx.hub.broadcast({
      type: "agent:spawned",
      timestamp: new Date().toISOString(),
      payload: {
        runId: ctx.runId,
        agentId: ctx.agentId,
        agentName: ctx.agentName || "API-Fuzzer",
        agentType: "api_fuzzer",
        color: ctx.color || "#FB923C",
        url: baseUrl,
      },
    });

    try {
      const targetRoute = ctx.testCase.target_route?.trim() || "/api/health";
      const endpoints = [{ path: targetRoute, method: "POST" }];

      const summary = await runApiFuzzSuite({
        baseUrl,
        endpoints,
        executionMode: ctx.config.executionMode,
        customHeaders: ctx.config.customHeaders,
        signal: ctx.signal,
      });

      ctx.hub.broadcast({
        type: "agent:action",
        timestamp: new Date().toISOString(),
        payload: {
          runId: ctx.runId,
          agentId: ctx.agentId,
          action: "api_fuzz_suite",
          target: targetRoute,
          detail: `${summary.totalProbes} probes · ${summary.serverErrors} 5xx · ${summary.stackTraceLeaks} leaks`,
        },
      });

      const ev = ctx.evidenceStore.saveJsonArtifact({
        runId: ctx.runId,
        testCaseId: ctx.testCase.id,
        type: "api_fuzz_report",
        label: `${ctx.testCase.code}_api_fuzz`,
        data: summary,
      });

      // Deterministic Gatekeeper: unhandled 500 crash or stack trace leak ALWAYS fails
      if (summary.serverErrors > 0 || summary.stackTraceLeaks > 0) {
        const topIssues = summary.findings
          .slice(0, 4)
          .map((f) => `[${f.status}] ${f.caseName}: ${f.issue}`)
          .join("; ");
        return {
          status: "fail",
          severity: summary.stackTraceLeaks > 0 ? "high" : "high",
          actual: `API fuzzing found ${summary.serverErrors} server error(s) and ${summary.stackTraceLeaks} stack trace leak(s). ${topIssues}`,
          evidenceIds: [ev.id],
          durationMs: Date.now() - start,
        };
      }

      if (summary.slowResponses > 0) {
        return {
          status: "partial",
          severity: "medium",
          actual: `All ${summary.totalProbes} probes handled safely, but ${summary.slowResponses} slow response(s) (>5s) detected.`,
          evidenceIds: [ev.id],
          durationMs: Date.now() - start,
        };
      }

      return {
        status: "pass",
        actual: `Passed ${summary.totalProbes} negative/auth API probes (${ctx.config.executionMode} mode) with 0 server crashes and 0 stack trace leaks.`,
        evidenceIds: [ev.id],
        durationMs: Date.now() - start,
      };
    } finally {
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
