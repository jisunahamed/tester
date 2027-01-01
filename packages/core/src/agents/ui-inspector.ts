import { z } from "zod";
import { captureScreenshot, navigate } from "../browser/actions";
import type { SubAgentContext, SubAgentExecutor, SubAgentResult } from "./types";

interface ViewportLayoutAudit {
  viewport: string;
  width: number;
  height: number;
  hasHorizontalOverflow: boolean;
  scrollWidth: number;
  innerWidth: number;
  brokenImages: string[];
  unlabeledButtons: number;
}

const UiAuditVerdictSchema = z.object({
  status: z.enum(["pass", "partial", "fail"]),
  actual: z.string().min(1),
  severity: z.enum(["critical", "high", "medium", "low"]).optional(),
  issues: z.array(z.string()).default([]),
});

function resolveTargetUrl(baseUrl: string | undefined, targetRoute?: string | null): string {
  if (!targetRoute) return baseUrl ?? "about:blank";
  if (/^https?:\/\//i.test(targetRoute)) return targetRoute;
  if (!baseUrl) return targetRoute;
  const origin = baseUrl.replace(/\/+$/, "");
  const route = targetRoute.startsWith("/") ? targetRoute : `/${targetRoute}`;
  return `${origin}${route}`;
}

async function runDomLayoutAudit(
  page: import("patchright").Page,
  label: string,
  width: number,
  height: number
): Promise<ViewportLayoutAudit> {
  return (await page.evaluate(
    ([lbl, w, h]) => {
      const scrollWidth = document.documentElement.scrollWidth;
      const innerWidth = window.innerWidth;
      const hasHorizontalOverflow = scrollWidth > innerWidth + 2;

      const brokenImages: string[] = [];
      for (const img of Array.from(document.querySelectorAll("img"))) {
        if (img.getAttribute("data-torve-overlay") === "true") continue;
        if (img.complete && img.naturalWidth === 0) {
          brokenImages.push(img.getAttribute("src") || "(unnamed img)");
        }
      }

      let unlabeledButtons = 0;
      for (const btn of Array.from(document.querySelectorAll("button"))) {
        if (btn.closest('[data-torve-overlay="true"]')) continue;
        const text = (btn.textContent || "").trim();
        const aria = (btn.getAttribute("aria-label") || "").trim();
        if (!text && !aria) {
          unlabeledButtons += 1;
        }
      }

      return {
        viewport: lbl,
        width: w,
        height: h,
        hasHorizontalOverflow,
        scrollWidth,
        innerWidth,
        brokenImages,
        unlabeledButtons,
      };
    },
    [label, width, height] as const
  )) as ViewportLayoutAudit;
}

export class UIInspectorAgent implements SubAgentExecutor {
  readonly agentType = "ui_inspector" as const;

  async execute(ctx: SubAgentContext): Promise<SubAgentResult> {
    const start = Date.now();
    const evidenceIds: string[] = [];
    const targetUrl = resolveTargetUrl(
      ctx.config.targetUrl,
      ctx.testCase.target_route
    );

    const session = await ctx.browserPool.createSession({
      runId: ctx.runId,
      agentId: ctx.agentId,
      agentName: ctx.agentName || "UI-Inspector",
      color: ctx.color || "#F43F5E",
      viewport: { width: 1280, height: 800 },
      enableScreencast: true,
    });

    try {
      await navigate(session, targetUrl, ctx.hub);

      // 1. Desktop (1280x800)
      await session.page.setViewportSize({ width: 1280, height: 800 });
      await session.page.waitForTimeout(200);
      const desktopAudit = await runDomLayoutAudit(
        session.page,
        "desktop",
        1280,
        800
      );
      const desktopShot = await captureScreenshot(session, { quality: 78 });
      const desktopEv = ctx.evidenceStore.saveScreenshot({
        runId: ctx.runId,
        testCaseId: ctx.testCase.id,
        bufferOrBase64: desktopShot.dataBase64,
        label: `${ctx.testCase.code}_desktop`,
        metadata: { viewport: "1280x800", url: session.page.url() },
      });
      evidenceIds.push(desktopEv.id);

      // 2. Mobile (390x844)
      await session.page.setViewportSize({ width: 390, height: 844 });
      await session.page.waitForTimeout(200);
      const mobileAudit = await runDomLayoutAudit(
        session.page,
        "mobile",
        390,
        844
      );
      const mobileShot = await captureScreenshot(session, { quality: 78 });
      const mobileEv = ctx.evidenceStore.saveScreenshot({
        runId: ctx.runId,
        testCaseId: ctx.testCase.id,
        bufferOrBase64: mobileShot.dataBase64,
        label: `${ctx.testCase.code}_mobile`,
        metadata: { viewport: "390x844", url: session.page.url() },
      });
      evidenceIds.push(mobileEv.id);

      const deterministicDefects: string[] = [];
      for (const a of [desktopAudit, mobileAudit]) {
        if (a.hasHorizontalOverflow) {
          deterministicDefects.push(
            `${a.viewport}: horizontal overflow (${a.scrollWidth}px > ${a.innerWidth}px)`
          );
        }
        if (a.brokenImages.length > 0) {
          deterministicDefects.push(
            `${a.viewport}: broken image(s) [${a.brokenImages.join(", ")}]`
          );
        }
        if (a.unlabeledButtons > 0) {
          deterministicDefects.push(
            `${a.viewport}: ${a.unlabeledButtons} unlabeled button(s)`
          );
        }
      }

      const auditDump = ctx.evidenceStore.saveJsonArtifact({
        runId: ctx.runId,
        testCaseId: ctx.testCase.id,
        type: "dom_ui_audit",
        label: `${ctx.testCase.code}_ui_audit`,
        data: {
          url: session.page.url(),
          desktopAudit,
          mobileAudit,
          deterministicDefects,
          consoleErrors: session.consoleErrors,
          networkErrors: session.networkErrors,
        },
      });
      evidenceIds.push(auditDump.id);

      const res = await ctx.router.generate({
        runId: ctx.runId,
        role: "vision",
        preset: ctx.config.modelPreset,
        request: {
          messages: [
            {
              role: "system",
              content:
                "You are Torve QA's UI Inspector. Review both Desktop (1280x800) and Mobile (390x844) screenshots alongside the deterministic DOM audit findings and return an objective UiAuditVerdict.",
            },
            {
              role: "user",
              content: [
                {
                  type: "text",
                  text: [
                    `Test Case: ${ctx.testCase.code} — ${ctx.testCase.title}`,
                    `URL: ${session.page.url()}`,
                    `Deterministic DOM Audit Findings:\n${
                      deterministicDefects.length > 0
                        ? deterministicDefects.map((d) => `- ${d}`).join("\n")
                        : "- None"
                    }`,
                    `Console Errors: ${session.consoleErrors.length}`,
                  ].join("\n\n"),
                },
                {
                  type: "image",
                  image: desktopShot.dataBase64,
                  mimeType: "image/jpeg",
                },
                {
                  type: "image",
                  image: mobileShot.dataBase64,
                  mimeType: "image/jpeg",
                },
              ],
            },
          ],
          schema: UiAuditVerdictSchema,
          signal: ctx.signal,
        },
      });

      const verdict = UiAuditVerdictSchema.parse(res.object);
      let finalStatus = verdict.status;
      let finalSeverity = verdict.severity;

      // Enforce Evidence Gatekeeper: critical deterministic defects cannot be hand-waved as 'pass'
      const hasCriticalDomDefect =
        desktopAudit.brokenImages.length > 0 ||
        mobileAudit.brokenImages.length > 0 ||
        desktopAudit.hasHorizontalOverflow ||
        mobileAudit.hasHorizontalOverflow;

      if (hasCriticalDomDefect && finalStatus === "pass") {
        finalStatus = "fail";
        finalSeverity = finalSeverity ?? "medium";
      }

      const actualText =
        deterministicDefects.length > 0
          ? `${verdict.actual} | DOM findings: ${deterministicDefects.join("; ")}`
          : verdict.actual;

      return {
        status: finalStatus,
        actual: actualText,
        severity: finalSeverity,
        evidenceIds,
        durationMs: Date.now() - start,
      };
    } finally {
      await ctx.browserPool.closeSession(session.sessionId, "completed");
    }
  }
}
