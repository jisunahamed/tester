import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type BrowserContext } from "patchright";
import { z } from "zod";
import {
  captureScreenshot,
  createBrowserTools,
  navigate,
} from "../browser/actions";
import { buildCursorOverlayInitScript } from "../browser/cursor-overlay";
import { resolveBrowserExecutable } from "../browser/launcher";
import type { BrowserSession } from "../browser/pool";
import { AdaptiveScreencast } from "../browser/screencast";
import { runAgentLoop, type AgentTool } from "../llm/agent-loop";
import { auditExtensionManifest } from "../tools/extension-manifest";
import {
  safeParseJsonArray,
  type SubAgentContext,
  type SubAgentExecutor,
  type SubAgentResult,
} from "./types";

const ExtensionVerdictSchema = z.object({
  status: z.enum(["pass", "partial", "fail", "blocked"]),
  actual: z.string().min(1),
  severity: z.enum(["critical", "high", "medium", "low"]).optional(),
  reproSteps: z.array(z.string()).default([]),
});

async function removeDirWithRetry(dir: string, attempts = 5): Promise<void> {
  for (let i = 0; i < attempts; i++) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 150));
    }
  }
}

async function resolveExtensionId(
  context: BrowserContext,
  manifestVersion?: number,
  timeoutMs = 8000
): Promise<string | null> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    // MV3: serviceWorkers()
    for (const sw of context.serviceWorkers()) {
      const m = sw.url().match(/^chrome-extension:\/\/([a-p]{32})\//i);
      if (m) return m[1];
    }

    // MV2 fallback: backgroundPages()
    if (manifestVersion === 2 || context.backgroundPages().length > 0) {
      for (const bp of context.backgroundPages()) {
        const m = bp.url().match(/^chrome-extension:\/\/([a-p]{32})\//i);
        if (m) return m[1];
      }
    }

    await new Promise((r) => setTimeout(r, 150));
  }

  return null;
}

export class ExtensionRunnerAgent implements SubAgentExecutor {
  readonly agentType = "extension_runner" as const;

  async execute(ctx: SubAgentContext): Promise<SubAgentResult> {
    const start = Date.now();
    const rawPath =
      ctx.config.extensionPath?.trim() || ctx.config.repoPath?.trim();

    if (!rawPath || !existsSync(rawPath)) {
      return {
        status: "blocked",
        actual: "No valid extensionPath or repoPath containing manifest.json provided.",
        evidenceIds: [],
        durationMs: Date.now() - start,
      };
    }

    const manifestAudit = auditExtensionManifest(rawPath);
    if (!manifestAudit.valid) {
      const ev = ctx.evidenceStore.saveJsonArtifact({
        runId: ctx.runId,
        testCaseId: ctx.testCase.id,
        type: "extension_report",
        label: `${ctx.testCase.code}_ext_manifest`,
        data: { manifestAudit, extensionId: null, loaded: false },
      });
      return {
        status: "fail",
        severity: "high",
        actual: `Extension manifest validation failed: ${manifestAudit.errors.join("; ")}`,
        evidenceIds: [ev.id],
        durationMs: Date.now() - start,
      };
    }

    const tmpDir = mkdtempSync(join(tmpdir(), `torve-ext-${ctx.runId}-`));
    let context: BrowserContext | null = null;
    let screencast: AdaptiveScreencast | null = null;
    const evidenceIds: string[] = [];
    let extensionId: string | null = null;
    const consoleErrors: string[] = [];
    const networkErrors: string[] = [];
    let capturedVerdict: z.infer<typeof ExtensionVerdictSchema> | null = null;

    ctx.hub.broadcast({
      type: "agent:spawned",
      timestamp: new Date().toISOString(),
      payload: {
        runId: ctx.runId,
        sessionId: ctx.agentId,
        agentId: ctx.agentId,
        agentName: ctx.agentName || "Ext-Runner",
        agentType: "extension_runner",
        color: ctx.color || "#34D399",
        url: manifestAudit.extensionDir,
      },
    });

    try {
      const exe = resolveBrowserExecutable();
      context = await chromium.launchPersistentContext(tmpDir, {
        executablePath:
          exe.source === "patchright-chromium" ? undefined : exe.executablePath,
        headless: false, // Using Chromium --headless=new for full extension support on Windows
        viewport: { width: 1280, height: 800 },
        args: [
          "--headless=new",
          `--disable-extensions-except=${manifestAudit.extensionDir}`,
          `--load-extension=${manifestAudit.extensionDir}`,
          "--no-first-run",
          "--no-sandbox",
          "--disable-dev-shm-usage",
        ],
      });

      await context.addInitScript({
        content: buildCursorOverlayInitScript({
          agentName: ctx.agentName || "Ext-Runner",
          color: ctx.color || "#34D399",
        }),
      });

      extensionId = await resolveExtensionId(
        context,
        manifestAudit.manifestVersion,
        8000
      );

      const page = context.pages()[0] ?? (await context.newPage());
      page.on("pageerror", (err) => consoleErrors.push(err.message));
      page.on("requestfailed", (req) => {
        networkErrors.push(`${req.method()} ${req.url()} -> ${req.failure()?.errorText ?? "failed"}`);
      });

      screencast = new AdaptiveScreencast(page, ctx.hub, {
        runId: ctx.runId,
        sessionId: ctx.agentId,
        agentId: ctx.agentId,
        agentName: ctx.agentName || "Ext-Runner",
        color: ctx.color || "#34D399",
        getStatusText: () => sessionShim.statusText,
      });
      await screencast.start("grid").catch(() => {});

      const sessionShim: BrowserSession = {
        sessionId: ctx.agentId,
        runId: ctx.runId,
        agentId: ctx.agentId,
        agentName: ctx.agentName || "Ext-Runner",
        color: ctx.color || "#34D399",
        context,
        page,
        viewport: { width: 1280, height: 800 },
        statusText: "extension loaded",
        consoleErrors,
        consoleWarnings: [],
        networkErrors: [],
        lastElements: [],
        screencast,
        mode: "grid",
      };

      const baseTools = createBrowserTools(sessionShim, ctx.runId, ctx.hub);

      const openPopupTool: AgentTool<any> = {
        name: "extension_open_popup",
        description: "Open the extension popup page (chrome-extension://<id>/<popupPath>).",
        parameters: z.object({}),
        execute: async () => {
          if (!extensionId) {
            return { ok: false, error: "Could not resolve extensionId." };
          }
          if (!manifestAudit.popupPath) {
            return { ok: false, error: "Extension manifest does not define a popup." };
          }
          const popupUrl = `chrome-extension://${extensionId}/${manifestAudit.popupPath}`;
          const res = await navigate(sessionShim, popupUrl, ctx.hub);
          return {
            ok: res.ok,
            extensionId,
            popupUrl,
            title: res.title,
            error: res.error,
          };
        },
      };

      const checkContentScriptTool: AgentTool<any> = {
        name: "extension_check_content_script",
        description: "Navigate to a target URL and verify content script injection without errors.",
        parameters: z.object({
          url: z.string().optional(),
          selector: z.string().optional(),
        }),
        execute: async (args: { url?: string; selector?: string }) => {
          const target = args.url || ctx.config.targetUrl;
          if (!target) {
            return { ok: false, error: "No targetUrl available for content script check." };
          }
          await navigate(sessionShim, target, ctx.hub);
          const foundSelector = args.selector
            ? await page
                .locator(args.selector)
                .first()
                .waitFor({ state: "attached", timeout: 2500 })
                .then(() => true)
                .catch(() => false)
            : undefined;
          return {
            ok: true,
            url: page.url(),
            extensionId,
            foundSelector,
            consoleErrors: consoleErrors.slice(-5),
          };
        },
      };

      const verdictTool: AgentTool<any> = {
        name: "submit_test_verdict",
        description: "Submit the final QA verdict for this extension test case.",
        parameters: ExtensionVerdictSchema,
        execute: async (args: z.infer<typeof ExtensionVerdictSchema>) => {
          capturedVerdict = args;
          return { ok: true, accepted: true };
        },
      };

      const steps = safeParseJsonArray(ctx.testCase.steps_json);
      const loopRes = await runAgentLoop({
        runId: ctx.runId,
        agentId: ctx.agentId,
        agentName: ctx.agentName || "Ext-Runner",
        color: ctx.color || "#34D399",
        role: "browser_fast",
        preset: ctx.config.modelPreset,
        systemPrompt:
          "You are Torve QA's Browser Extension Runner. Test the loaded Chrome extension popup and content scripts, then call submit_test_verdict.",
        initialPrompt: [
          `Extension: ${manifestAudit.name} v${manifestAudit.version} (MV${manifestAudit.manifestVersion})`,
          `Resolved Extension ID: ${extensionId ?? "NOT_RESOLVED"}`,
          `Popup: ${manifestAudit.popupPath ?? "none"}`,
          `Target URL: ${ctx.config.targetUrl ?? "none"}`,
          `Test Case: ${ctx.testCase.code} — ${ctx.testCase.title}`,
          `Steps:\n${steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}`,
          `Expected: ${ctx.testCase.expected}`,
        ].join("\n\n"),
        tools: [...baseTools, openPopupTool, checkContentScriptTool, verdictTool],
        router: ctx.router,
        hub: ctx.hub,
        db: ctx.db,
        maxTurns: 12,
        signal: ctx.signal,
      });

      const shot = await captureScreenshot(sessionShim, { quality: 75 }).catch(
        () => null
      );
      if (shot) {
        const evShot = ctx.evidenceStore.saveScreenshot({
          runId: ctx.runId,
          testCaseId: ctx.testCase.id,
          bufferOrBase64: shot.dataBase64,
          label: `${ctx.testCase.code}_ext_final`,
          metadata: { extensionId, url: page.url() },
        });
        evidenceIds.push(evShot.id);
      }

      const evReport = ctx.evidenceStore.saveJsonArtifact({
        runId: ctx.runId,
        testCaseId: ctx.testCase.id,
        type: "extension_report",
        label: `${ctx.testCase.code}_extension_report`,
        data: {
          manifestAudit,
          extensionId,
          consoleErrors,
          networkErrors,
          finalUrl: page.url(),
        },
      });
      evidenceIds.push(evReport.id);

      const finalVerdict = capturedVerdict as z.infer<
        typeof ExtensionVerdictSchema
      > | null;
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

      return {
        status: extensionId ? "partial" : "fail",
        severity: extensionId ? "low" : "high",
        actual: extensionId
          ? `Extension loaded (ID ${extensionId}), loop ended without verdict (${loopRes.reason ?? "done"}).`
          : "Extension loaded in Chromium but failed to resolve extensionId / service worker.",
        evidenceIds,
        durationMs: Date.now() - start,
      };
    } finally {
      await screencast?.stop().catch(() => {});
      await context?.close().catch(() => {});
      await removeDirWithRetry(tmpDir);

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
