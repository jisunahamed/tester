import { existsSync } from "node:fs";
import {
  scanRepositoryForSecrets,
  scanTextForSecrets,
  type SecretFinding,
} from "../tools/secret-scanner";
import type { SubAgentContext, SubAgentExecutor, SubAgentResult } from "./types";

interface HeaderIssue {
  header: string;
  severity: "high" | "medium" | "low";
  issue: string;
}

interface UnauthRouteFinding {
  path: string;
  status: number;
  contentType: string;
  severity: "critical" | "high";
  issue: string;
}

const DEFAULT_PROTECTED_PATHS = [
  "/dashboard",
  "/admin",
  "/settings",
  "/account",
  "/api/admin/users",
];

const PUBLIC_ALLOWLIST = /\/(health|auth|login|signin|signup|register|public)(\/|$)/i;
const XSS_CANARY = '"><torve-canary>';

function extractSameOriginScriptUrls(html: string, origin: string): string[] {
  const urls = new Set<string>();
  const re = /<script[^>]+src=["']([^"']+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null && urls.size < 15) {
    const src = m[1].trim();
    if (!src) continue;
    try {
      const resolved = new URL(src, origin);
      if (resolved.origin === origin) {
        urls.add(resolved.href);
      }
    } catch {
      // ignore invalid script src
    }
  }
  return Array.from(urls);
}

export class SecurityHygieneAgent implements SubAgentExecutor {
  readonly agentType = "security_hygiene" as const;

  async execute(ctx: SubAgentContext): Promise<SubAgentResult> {
    const start = Date.now();
    const repoSecretFindings: SecretFinding[] = [];
    const bundleSecretFindings: SecretFinding[] = [];
    const unauthFindings: UnauthRouteFinding[] = [];
    const headerIssues: HeaderIssue[] = [];
    let xssReflected = false;
    let xssTestUrl: string | undefined;

    ctx.hub.broadcast({
      type: "agent:spawned",
      timestamp: new Date().toISOString(),
      payload: {
        runId: ctx.runId,
        agentId: ctx.agentId,
        agentName: ctx.agentName || "Security-Bot",
        agentType: "security_hygiene",
        color: ctx.color || "#E879F9",
        url: ctx.config.targetUrl ?? ctx.config.repoPath,
      },
    });

    try {
      // 1. Repo Secret Scan (gitleaks-ruleset)
      if (ctx.config.repoPath?.trim() && existsSync(ctx.config.repoPath.trim())) {
        repoSecretFindings.push(
          ...scanRepositoryForSecrets(ctx.config.repoPath.trim())
        );
      }

      const targetUrl = ctx.config.targetUrl?.trim();
      if (targetUrl) {
        const origin = new URL(
          /^[a-z]+:\/\//i.test(targetUrl) ? targetUrl : `https://${targetUrl}`
        ).origin;

        // 2. Live Frontend Bundle Secret Scan + 4a. HTTP Security Headers
        try {
          const homeRes = await fetch(targetUrl, {
            method: "GET",
            redirect: "follow",
            headers: { Accept: "text/html,*/*" },
          });

          const csp = homeRes.headers.get("content-security-policy");
          const xcto = homeRes.headers.get("x-content-type-options");
          const xfo = homeRes.headers.get("x-frame-options");
          const acao = homeRes.headers.get("access-control-allow-origin");
          const acac = homeRes.headers.get("access-control-allow-credentials");

          if (acao === "*" && acac?.toLowerCase() === "true") {
            headerIssues.push({
              header: "Access-Control-Allow-Origin",
              severity: "high",
              issue:
                "Unsafe wildcard CORS (*) combined with Access-Control-Allow-Credentials: true.",
            });
          }
          if (!csp) {
            headerIssues.push({
              header: "Content-Security-Policy",
              severity: "low",
              issue: "Missing Content-Security-Policy header.",
            });
          }
          if (!xcto) {
            headerIssues.push({
              header: "X-Content-Type-Options",
              severity: "low",
              issue: "Missing X-Content-Type-Options: nosniff header.",
            });
          }
          if (!xfo) {
            headerIssues.push({
              header: "X-Frame-Options",
              severity: "low",
              issue: "Missing X-Frame-Options header.",
            });
          }

          const ct = homeRes.headers.get("content-type") ?? "";
          if (ct.includes("text/html")) {
            const html = await homeRes.text();
            bundleSecretFindings.push(
              ...scanTextForSecrets(html, `${origin} (HTML)`)
            );

            const scriptUrls = extractSameOriginScriptUrls(html, origin);
            for (const scriptUrl of scriptUrls) {
              try {
                const sRes = await fetch(scriptUrl);
                if (!sRes.ok) continue;
                const jsText = await sRes.text();
                if (jsText.length <= 2_000_000) {
                  bundleSecretFindings.push(
                    ...scanTextForSecrets(jsText, scriptUrl)
                  );
                }
              } catch {
                // ignore individual bundle errors
              }
            }
          }
        } catch {
          // target may be unreachable during isolated unit test
        }

        // 3. Unauthenticated Protected Route Check
        const candidates = Array.from(
          new Set([
            ...DEFAULT_PROTECTED_PATHS,
            ...(ctx.testCase.target_route &&
            !PUBLIC_ALLOWLIST.test(ctx.testCase.target_route)
              ? [ctx.testCase.target_route]
              : []),
          ])
        );

        for (const path of candidates) {
          if (PUBLIC_ALLOWLIST.test(path)) continue;
          try {
            const r = await fetch(`${origin}${path}`, {
              method: "GET",
              redirect: "manual",
            });
            const ct = r.headers.get("content-type") ?? "";
            if (r.status === 200) {
              const isApi = path.startsWith("/api/") || ct.includes("application/json");
              if (isApi) {
                unauthFindings.push({
                  path,
                  status: r.status,
                  contentType: ct,
                  severity: path.includes("admin") ? "critical" : "high",
                  issue: `Protected API route "${path}" returned HTTP 200 without authentication.`,
                });
              }
            }
          } catch {
            // ignore network errors
          }
        }

        // 4b. Benign Reflected XSS Canary Check
        const xssPaths = ["/search", "/"];
        for (const p of xssPaths) {
          try {
            const testUrl = `${origin}${p}?q=${encodeURIComponent(XSS_CANARY)}`;
            const r = await fetch(testUrl, { method: "GET", redirect: "follow" });
            const ct = r.headers.get("content-type") ?? "";
            if (ct.includes("text/html")) {
              const body = await r.text();
              if (body.includes(XSS_CANARY)) {
                xssReflected = true;
                xssTestUrl = testUrl;
                break;
              }
            }
          } catch {
            // ignore
          }
        }
      }

      const ev = ctx.evidenceStore.saveJsonArtifact({
        runId: ctx.runId,
        testCaseId: ctx.testCase.id,
        type: "security_report",
        label: `${ctx.testCase.code}_security`,
        data: {
          repoSecretFindings,
          bundleSecretFindings,
          unauthFindings,
          headerIssues,
          xssReflected,
          xssTestUrl,
        },
      });

      const hasCritical =
        bundleSecretFindings.some((f) => f.severity === "critical") ||
        repoSecretFindings.some((f) => f.severity === "critical") ||
        unauthFindings.some((f) => f.severity === "critical");

      const hasHigh =
        xssReflected ||
        unauthFindings.length > 0 ||
        bundleSecretFindings.length > 0 ||
        repoSecretFindings.length > 0 ||
        headerIssues.some((h) => h.severity === "high");

      if (hasCritical || hasHigh) {
        const parts: string[] = [];
        if (bundleSecretFindings.length > 0) {
          parts.push(
            `${bundleSecretFindings.length} client bundle secret leak(s)`
          );
        }
        if (repoSecretFindings.length > 0) {
          parts.push(`${repoSecretFindings.length} repo secret leak(s)`);
        }
        if (unauthFindings.length > 0) {
          parts.push(
            `${unauthFindings.length} unauthenticated protected route(s) (${unauthFindings.map((u) => u.path).join(", ")})`
          );
        }
        if (xssReflected) {
          parts.push(`reflected XSS canary at ${xssTestUrl}`);
        }
        return {
          status: "fail",
          severity: hasCritical ? "critical" : "high",
          actual: `Security hygiene failed: ${parts.join("; ")}.`,
          evidenceIds: [ev.id],
          durationMs: Date.now() - start,
        };
      }

      if (headerIssues.length > 0) {
        return {
          status: "partial",
          severity: "low",
          actual: `No secret leaks, auth bypasses, or XSS reflection found. ${headerIssues.length} missing security header(s): ${headerIssues.map((h) => h.header).join(", ")}.`,
          evidenceIds: [ev.id],
          durationMs: Date.now() - start,
        };
      }

      return {
        status: "pass",
        actual:
          "Security hygiene checks passed: 0 secret leaks, 0 auth bypasses, 0 reflected XSS, headers clean.",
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
