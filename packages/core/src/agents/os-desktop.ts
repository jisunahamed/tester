import { dirname } from "node:path";
import { z } from "zod";
import { runAgentLoop, type AgentTool } from "../llm/agent-loop";
import { createOsDesktopTools } from "../os/actions";
import { DesktopStreamer } from "../os/desktop-streamer";
import {
  inspectInstallerFile,
  type InstallerMetadata,
} from "../os/installer-inspector";
import {
  resolveDesktopSandboxProvider,
  type DesktopSandboxProvider,
  type DesktopSandboxSession,
  type GuestExecResult,
  type InstalledAppEntry,
} from "../os/sandbox";
import {
  safeParseJsonArray,
  type SubAgentContext,
  type SubAgentExecutor,
  type SubAgentResult,
} from "./types";

const DesktopVerdictSchema = z.object({
  status: z.enum(["pass", "partial", "fail", "blocked"]),
  actual: z.string().min(1),
  severity: z.enum(["critical", "high", "medium", "low"]).optional(),
  reproSteps: z.array(z.string()).default([]),
  installedAppName: z.string().optional(),
  installLocation: z.string().optional(),
});

export class OsDesktopAgent implements SubAgentExecutor {
  readonly agentType = "os_desktop" as const;

  constructor(private readonly customProvider?: DesktopSandboxProvider) {}

  async execute(ctx: SubAgentContext): Promise<SubAgentResult> {
    const start = Date.now();
    const evidenceIds: string[] = [];

    // Stage 1: Pre-Flight Installer Inspection
    let installerMeta: InstallerMetadata | null = null;
    if (ctx.config.installerPath?.trim()) {
      installerMeta = inspectInstallerFile(ctx.config.installerPath.trim());
      if (!installerMeta.exists) {
        const ev = ctx.evidenceStore.saveJsonArtifact({
          runId: ctx.runId,
          testCaseId: ctx.testCase.id,
          type: "os_desktop_report",
          label: `${ctx.testCase.code}_desktop_report`,
          data: { installerMeta, stage: "preflight_failed" },
        });
        return {
          status: "fail",
          severity: "high",
          actual: installerMeta.error ?? "Installer file not found.",
          evidenceIds: [ev.id],
          durationMs: Date.now() - start,
        };
      }
    }

    const provider = await resolveDesktopSandboxProvider({
      requestedKind: ctx.config.sandboxKind ?? "auto",
      db: ctx.db,
      customProvider: this.customProvider,
    });

    let session: DesktopSandboxSession | null = null;
    let streamer: DesktopStreamer | null = null;

    let preInstallApps: InstalledAppEntry[] = [];
    let postInstallApps: InstalledAppEntry[] = [];
    let installExec: GuestExecResult | null = null;
    let uninstallExec: GuestExecResult | null = null;
    let leftoverAppEntries: InstalledAppEntry[] = [];
    let leftoverPathFound = false;
    let detectedInstallLocation: string | undefined;
    let capturedVerdict: z.infer<typeof DesktopVerdictSchema> | null = null;

    try {
      session = await provider.provision({
        runId: ctx.runId,
        testCaseId: ctx.testCase.id,
        installerPath: ctx.config.installerPath,
        dataDir: dirname(ctx.db.dbPath),
      });

      streamer = new DesktopStreamer(session.driver, ctx.hub, {
        sessionId: `os-${ctx.agentId}`,
        runId: ctx.runId,
        agentId: ctx.agentId,
        agentName: ctx.agentName || "Desktop-QA",
        color: ctx.color || "#22D3EE",
        windowTitle: ctx.config.expectedWindowTitle,
      });
      streamer.start("grid");

      // Baseline pre-install snapshot
      preInstallApps = await session.listInstalledApps().catch(() => []);
      const preNames = new Set(preInstallApps.map((a) => a.name.toLowerCase()));

      // Stage 2: Silent install (if configured) + interactive GUI agent loop
      if (ctx.config.silentInstallArgs?.trim() && ctx.config.installerPath) {
        const cmd = `"${ctx.config.installerPath}" ${ctx.config.silentInstallArgs.trim()}`;
        installExec = await session.execGuestCommand(cmd, { timeoutMs: 120_000 });
        if (installExec.exitCode !== 0 && installExec.exitCode !== 3010) {
          const ev = ctx.evidenceStore.saveJsonArtifact({
            runId: ctx.runId,
            testCaseId: ctx.testCase.id,
            type: "os_desktop_report",
            label: `${ctx.testCase.code}_desktop_report`,
            data: {
              installerMeta,
              sandboxKind: session.kind,
              installExec,
              stage: "install_failed",
            },
          });
          return {
            status: "fail",
            severity: "high",
            actual: `Silent install exited with code ${installExec.exitCode}: ${installExec.stderr || installExec.stdout}`,
            evidenceIds: [ev.id],
            durationMs: Date.now() - start,
          };
        }
      }

      const osTools = createOsDesktopTools({
        driver: session.driver,
        streamer,
        runId: ctx.runId,
        testCaseId: ctx.testCase.id,
        agentId: ctx.agentId,
        agentName: ctx.agentName || "Desktop-QA",
        color: ctx.color || "#22D3EE",
        hub: ctx.hub,
        db: ctx.db,
        evidenceStore: ctx.evidenceStore,
        windowTitle: ctx.config.expectedWindowTitle,
      });

      const sandboxExecTool: AgentTool<any> = {
        name: "sandbox_exec",
        description: "Run a command inside the isolated desktop sandbox.",
        parameters: z.object({ command: z.string().min(1) }),
        execute: async (args: { command: string }) =>
          session!.execGuestCommand(args.command),
      };

      const checkInstalledTool: AgentTool<any> = {
        name: "sandbox_check_installed",
        description: "List installed applications inside the disposable sandbox.",
        parameters: z.object({}),
        execute: async () => session!.listInstalledApps(),
      };

      const verdictTool: AgentTool<any> = {
        name: "submit_desktop_verdict",
        description: "Submit the final QA verdict for this desktop application test.",
        parameters: DesktopVerdictSchema,
        execute: async (args: z.infer<typeof DesktopVerdictSchema>) => {
          capturedVerdict = args;
          return { ok: true, accepted: true };
        },
      };

      const steps = safeParseJsonArray(ctx.testCase.steps_json);
      const loopRes = await runAgentLoop({
        runId: ctx.runId,
        agentId: ctx.agentId,
        agentName: ctx.agentName || "Desktop-QA",
        color: ctx.color || "#22D3EE",
        role: "browser_fast",
        preset: ctx.config.modelPreset,
        systemPrompt:
          "You are Torve QA's Desktop Application QA Agent running inside an isolated sandbox. Install, launch, and test the app UI via os_snapshot/os_click_element/os_click_coords, then call submit_desktop_verdict.",
        initialPrompt: [
          `Sandbox Kind: ${session.kind}`,
          `Installer: ${installerMeta ? `${installerMeta.filePath} (${installerMeta.kind}, ${installerMeta.sizeBytes} bytes)` : "none"}`,
          `Expected Window: ${ctx.config.expectedWindowTitle ?? "any"}`,
          `Test Case: ${ctx.testCase.code} — ${ctx.testCase.title}`,
          `Steps:\n${steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}`,
          `Expected: ${ctx.testCase.expected}`,
        ].join("\n\n"),
        tools: [...osTools, sandboxExecTool, checkInstalledTool, verdictTool],
        router: ctx.router,
        hub: ctx.hub,
        db: ctx.db,
        maxTurns: 14,
        keepFullTurns: 2,
        signal: ctx.signal,
      });

      // Capture final screenshot proof
      const cap = await session.driver
        .captureScreen({
          windowTitle: ctx.config.expectedWindowTitle,
          maxWidth: 1280,
          quality: 75,
        })
        .catch(() => null);
      if (cap) {
        const shotEv = ctx.evidenceStore.saveScreenshot({
          runId: ctx.runId,
          testCaseId: ctx.testCase.id,
          bufferOrBase64: cap.dataBase64,
          label: `${ctx.testCase.code}_desktop_final`,
          metadata: { sandboxKind: session.kind },
        });
        evidenceIds.push(shotEv.id);
      }

      const finalVerdict = capturedVerdict as z.infer<
        typeof DesktopVerdictSchema
      > | null;

      // Stage 3: Clean Uninstall & Leftover Verification
      postInstallApps = await session.listInstalledApps().catch(() => []);
      const newlyInstalled = postInstallApps.filter(
        (a) => !preNames.has(a.name.toLowerCase())
      );

      const targetUninstallCmd =
        ctx.config.uninstallCommand?.trim() ||
        newlyInstalled[0]?.uninstallString;
      detectedInstallLocation =
        finalVerdict?.installLocation || newlyInstalled[0]?.installLocation;

      if (
        ctx.config.executionMode !== "prod_safe" &&
        targetUninstallCmd &&
        !ctx.signal.aborted
      ) {
        uninstallExec = await session.execGuestCommand(targetUninstallCmd, {
          timeoutMs: 90_000,
        });

        const afterUninstallApps = await session
          .listInstalledApps()
          .catch(() => []);
        leftoverAppEntries = afterUninstallApps.filter(
          (a) => !preNames.has(a.name.toLowerCase())
        );

        if (detectedInstallLocation) {
          leftoverPathFound = await session
            .pathExists(detectedInstallLocation)
            .catch(() => false);
        }
      }

      let finalStatus = finalVerdict?.status ?? (loopRes.status === "aborted" ? "blocked" : "partial");
      let finalSeverity = finalVerdict?.severity;
      let actual =
        finalVerdict?.actual ??
        `Desktop QA finished without explicit verdict (${loopRes.reason ?? "done"}).`;

      const leftoverNotes: string[] = [];
      if (leftoverAppEntries.length > 0) {
        leftoverNotes.push(
          `leftover registry entries: ${leftoverAppEntries.map((a) => a.name).join(", ")}`
        );
      }
      if (leftoverPathFound && detectedInstallLocation) {
        leftoverNotes.push(
          `leftover install directory not deleted: ${detectedInstallLocation}`
        );
      }

      if (leftoverNotes.length > 0) {
        if (finalStatus === "pass") {
          finalStatus = "partial";
          finalSeverity = finalSeverity ?? "medium";
        }
        actual = `${actual} | Uninstall Hygiene Defect: ${leftoverNotes.join("; ")}`;
      }

      const evReport = ctx.evidenceStore.saveJsonArtifact({
        runId: ctx.runId,
        testCaseId: ctx.testCase.id,
        type: "os_desktop_report",
        label: `${ctx.testCase.code}_desktop_report`,
        data: {
          installerMeta,
          sandboxKind: session.kind,
          preInstallCount: preInstallApps.length,
          postInstallCount: postInstallApps.length,
          newlyInstalled,
          installExec,
          uninstallExec,
          leftoverAppEntries,
          leftoverPathFound,
          detectedInstallLocation,
        },
      });
      evidenceIds.push(evReport.id);

      return {
        status: finalStatus,
        actual,
        severity: finalSeverity,
        reproSteps: finalVerdict?.reproSteps,
        evidenceIds,
        durationMs: Date.now() - start,
      };
    } finally {
      streamer?.stop();
      await session?.destroy().catch(() => {});
    }
  }
}
