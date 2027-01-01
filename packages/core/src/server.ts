import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import {
  AuditConfigSchema,
  CloudSandboxSettingsSchema,
  CustomTestCaseInputSchema,
  DiscoveryResultSchema,
  ExportFormatSchema,
  HandoffFormatSchema,
  HandoffTargetAgentSchema,
  McpServerConfigSchema,
  ModelPresetsConfigSchema,
  ModelTestRequestSchema,
  SettingsUpdateSchema,
  TestCasePatchSchema,
  type HealthResponse,
  type ModelTestResponse,
} from "@torve-qa/shared";
import { z } from "zod";
import {
  checkBrowserHealth,
  DemoSwarmRunner,
  HybridBrowserPool,
} from "./browser";
import type { DbContext } from "./db/client";
import { ActionCacheService } from "./cache";
import { runDiscovery } from "./discovery";
import { EvidenceStore } from "./evidence";
import {
  DEFAULT_MODEL_PRESETS,
  MODEL_PRESETS_KEY,
  TorveCatalog,
  TorveModelRouter,
  VercelTorveTransport,
} from "./llm";
import { McpHostManager } from "./mcp";
import {
  CLOUD_SANDBOX_SETTINGS_KEY,
  DesktopStreamer,
  detectSandboxCapabilities,
  getCloudSandboxSettings,
  resolveOsDesktopDriver,
} from "./os";
import {
  ExecutionModePolicyError,
  generateMasterTestPlan,
} from "./planner";
import {
  compareRuns,
  createSmartRetestRun,
  previewSmartRetest,
} from "./regression";
import {
  buildFixHandoff,
  buildReplayTimeline,
  exportRunReport,
  parseTraceSummary,
  saveFixHandoffToDisk,
} from "./reports";
import { AuditRunner, RunController } from "./runner";
import {
  buildRequirementTraceability,
  calculateScoreBreakdown,
  correlateRootCauses,
} from "./scoring";
import { runSystemDoctor } from "./system";
import { WsHub, type WsSocketData } from "./ws/hub";

export const CORE_VERSION = "1.0.0";

const STATIC_MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
};

function resolveDefaultUiDir(): string | null {
  const fromEnv = process.env.TORVE_QA_UI_DIR?.trim();
  if (fromEnv && existsSync(join(fromEnv, "index.html"))) {
    return resolve(fromEnv);
  }
  const candidates = [
    resolve(process.cwd(), "apps", "desktop", "dist"),
    resolve(process.cwd(), "..", "..", "apps", "desktop", "dist"),
  ];
  for (const dir of candidates) {
    if (existsSync(join(dir, "index.html"))) {
      return dir;
    }
  }
  return null;
}

export interface CoreServerOptions {
  host?: string;
  port?: number;
  db: DbContext;
  hub?: WsHub;
  browserPool?: HybridBrowserPool;
  staticUiDir?: string | null;
}

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS,
    },
  });
}

export function createCoreServer(options: CoreServerOptions) {
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? Number(process.env.PORT ?? "43110");
  const { db } = options;
  const staticUiDir =
    options.staticUiDir === null
      ? null
      : options.staticUiDir
        ? resolve(options.staticUiDir)
        : resolveDefaultUiDir();
  const hub = options.hub ?? new WsHub();
  const browserPool = options.browserPool ?? new HybridBrowserPool(hub);
  const runController = new RunController(hub);
  const evidenceStore = new EvidenceStore(db);
  const actionCache = new ActionCacheService(db);
  const mcpHost = new McpHostManager(db);
  const auditRunner = new AuditRunner({
    db,
    browserPool,
    evidenceStore,
    hub,
    runController,
  });
  const demoSwarm = new DemoSwarmRunner(browserPool, runController, hub);
  let activeOsPreview: DesktopStreamer | null = null;
  let focusedOsSessionId: string | null = null;

  const setUnifiedFocus = (sessionId: string | null) => {
    if (sessionId && sessionId.startsWith("os-")) {
      focusedOsSessionId = sessionId;
      activeOsPreview?.setMode(
        activeOsPreview.getSessionInfo().sessionId === sessionId ? "focus" : "grid"
      );
      void browserPool.setFocusSession(null);
    } else {
      focusedOsSessionId = null;
      activeOsPreview?.setMode("grid");
      void browserPool.setFocusSession(sessionId);
    }
  };

  hub.setFocusHandler(setUnifiedFocus);
  const catalog = new TorveCatalog(db);
  const startedAt = Date.now();
  let activeRunId: string | null = null;

  const server = Bun.serve<WsSocketData>({
    hostname: host,
    port,

    fetch(req, srv) {
      const url = new URL(req.url);
      const method = req.method.toUpperCase();

      if (method === "OPTIONS") {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }

      if (url.pathname === "/ws") {
        const upgraded = srv.upgrade(req, {
          data: {
            id: randomUUID(),
            connectedAt: new Date().toISOString(),
          },
        });
        if (upgraded) return undefined;
        return new Response("WebSocket upgrade failed", { status: 400 });
      }

      if (url.pathname === "/health" && method === "GET") {
        const body: HealthResponse = {
          ok: db.isConnected(),
          version: CORE_VERSION,
          sqlite: db.isConnected() ? "connected" : "disconnected",
          uptimeMs: Date.now() - startedAt,
          activeRunId,
          browser: checkBrowserHealth(),
        };
        return jsonResponse(body);
      }

      if (url.pathname === "/api/browser/sessions" && method === "GET") {
        const allSessions = [
          ...browserPool.listSessions(),
          ...(activeOsPreview ? [activeOsPreview.getSessionInfo()] : []),
        ];
        return jsonResponse({
          ok: true,
          focusedSessionId:
            focusedOsSessionId ?? browserPool.getFocusedSessionId(),
          sessions: allSessions,
        });
      }

      if (url.pathname === "/api/browser/focus" && method === "POST") {
        return req
          .json()
          .then(async (payload: unknown) => {
            const body = (payload ?? {}) as { sessionId?: string | null };
            const sessionId =
              typeof body.sessionId === "string" || body.sessionId === null
                ? body.sessionId
                : null;
            setUnifiedFocus(sessionId);
            return jsonResponse({
              ok: true,
              focusedSessionId:
                focusedOsSessionId ?? browserPool.getFocusedSessionId(),
            });
          })
          .catch(() =>
            jsonResponse({ ok: false, error: "Invalid JSON body." }, 400)
          );
      }

      if (url.pathname === "/api/os/sandbox/capabilities" && method === "GET") {
        return detectSandboxCapabilities(db)
          .then((capabilities) => jsonResponse({ ok: true, capabilities }))
          .catch((err) =>
            jsonResponse(
              {
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              },
              500
            )
          );
      }

      if (url.pathname === "/api/os/sandbox/cloud-settings" && method === "GET") {
        const cfg = getCloudSandboxSettings(db);
        return jsonResponse({
          ok: true,
          settings: cfg
            ? {
                ...cfg,
                apiKey: cfg.apiKey ? "********" : "",
                hasApiKey: Boolean(cfg.apiKey),
              }
            : null,
        });
      }

      if (url.pathname === "/api/os/sandbox/cloud-settings" && method === "POST") {
        return req
          .json()
          .then((payload: unknown) => {
            const parsed = CloudSandboxSettingsSchema.safeParse(payload);
            if (!parsed.success) {
              return jsonResponse(
                {
                  ok: false,
                  error: "Invalid cloud sandbox settings.",
                  issues: parsed.error.issues,
                },
                400
              );
            }
            const existing = getCloudSandboxSettings(db);
            const next = {
              ...parsed.data,
              apiKey:
                parsed.data.apiKey === "********"
                  ? existing?.apiKey
                  : parsed.data.apiKey,
            };
            db.setSettings({
              [CLOUD_SANDBOX_SETTINGS_KEY]: JSON.stringify(next),
            });
            return jsonResponse({ ok: true, settings: next });
          })
          .catch(() =>
            jsonResponse({ ok: false, error: "Invalid JSON body." }, 400)
          );
      }

      if (url.pathname === "/api/os/health" && method === "GET") {
        return resolveOsDesktopDriver({ allowInput: false })
          .then((driver) => driver.health())
          .then((osHealth) => jsonResponse({ ok: true, health: osHealth }))
          .catch((err) =>
            jsonResponse(
              {
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              },
              500
            )
          );
      }

      if (url.pathname === "/api/os/windows" && method === "GET") {
        return resolveOsDesktopDriver({ allowInput: false })
          .then((driver) => driver.listWindows())
          .then((windows) => jsonResponse({ ok: true, windows }))
          .catch((err) =>
            jsonResponse(
              {
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              },
              500
            )
          );
      }

      if (url.pathname === "/api/os/preview/start" && method === "POST") {
        return req
          .json()
          .catch(() => ({}))
          .then(async (payload: unknown) => {
            const body = (payload ?? {}) as { windowTitle?: string };
            if (activeOsPreview) {
              activeOsPreview.stop();
              activeOsPreview = null;
            }
            const driver = await resolveOsDesktopDriver({ allowInput: false });
            const sessionId = `os-preview-${randomUUID().slice(0, 6)}`;
            activeOsPreview = new DesktopStreamer(driver, hub, {
              sessionId,
              runId: activeRunId ?? "os_preview",
              agentId: sessionId,
              agentName: body.windowTitle
                ? `OS: ${body.windowTitle.slice(0, 18)}`
                : "OS Desktop",
              color: "#A78BFA",
              windowTitle: body.windowTitle,
            });
            activeOsPreview.start("grid");
            return jsonResponse({
              ok: true,
              sessionId,
              driver: driver.kind,
              session: activeOsPreview.getSessionInfo(),
            });
          })
          .catch((err) =>
            jsonResponse(
              {
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              },
              500
            )
          );
      }

      if (url.pathname === "/api/os/preview/stop" && method === "POST") {
        if (activeOsPreview) {
          activeOsPreview.stop();
          if (
            focusedOsSessionId === activeOsPreview.getSessionInfo().sessionId
          ) {
            focusedOsSessionId = null;
          }
          activeOsPreview = null;
        }
        return jsonResponse({ ok: true });
      }

      if (url.pathname === "/api/browser/demo/start" && method === "POST") {
        return req
          .json()
          .catch(() => ({}))
          .then(async (payload: unknown) => {
            const body = (payload ?? {}) as {
              count?: number;
              targetUrl?: string;
            };
            const started = await demoSwarm.start({
              count: body.count,
              targetUrl: body.targetUrl,
            });
            activeRunId = started.runId;
            return jsonResponse({ ok: true, ...started });
          })
          .catch((err) =>
            jsonResponse(
              {
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              },
              500
            )
          );
      }

      if (url.pathname === "/api/browser/demo/stop" && method === "POST") {
        return demoSwarm
          .stop()
          .then(() => jsonResponse({ ok: true }))
          .catch((err) =>
            jsonResponse(
              {
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              },
              500
            )
          );
      }

      if (url.pathname === "/api/runs/compare" && method === "GET") {
        const baseId = url.searchParams.get("base")?.trim() ?? "";
        const targetId = url.searchParams.get("target")?.trim() ?? "";
        if (!baseId || !targetId) {
          return jsonResponse(
            {
              ok: false,
              error: "Both 'base' and 'target' query params are required.",
            },
            400
          );
        }
        try {
          const diff = compareRuns(db, baseId, targetId);
          return jsonResponse({ ok: true, diff });
        } catch (err) {
          return jsonResponse(
            {
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            },
            404
          );
        }
      }

      // POST /api/runs/:id/smart-retest/preview
      const retestPreviewMatch = url.pathname.match(
        /^\/api\/runs\/([^/]+)\/smart-retest\/preview$/
      );
      if (retestPreviewMatch && method === "POST") {
        const baseRunId = decodeURIComponent(retestPreviewMatch[1]);
        return req
          .json()
          .catch(() => ({}))
          .then(async (payload: unknown) => {
            const body = (payload ?? {}) as {
              baseRef?: string;
              includeUncommitted?: boolean;
            };
            const preview = await previewSmartRetest({
              db,
              baseRunId,
              baseRef: body.baseRef,
              includeUncommitted: body.includeUncommitted,
            });
            return jsonResponse({ ok: true, preview });
          })
          .catch((err) =>
            jsonResponse(
              {
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              },
              404
            )
          );
      }

      // POST /api/runs/:id/smart-retest/create
      const retestCreateMatch = url.pathname.match(
        /^\/api\/runs\/([^/]+)\/smart-retest\/create$/
      );
      if (retestCreateMatch && method === "POST") {
        const baseRunId = decodeURIComponent(retestCreateMatch[1]);
        return req
          .json()
          .catch(() => ({}))
          .then(async (payload: unknown) => {
            const body = (payload ?? {}) as {
              baseRef?: string;
              includeUncommitted?: boolean;
              selectedCodes?: string[];
              autoStart?: boolean;
            };
            const created = await createSmartRetestRun({
              db,
              baseRunId,
              baseRef: body.baseRef,
              includeUncommitted: body.includeUncommitted,
              selectedCodes: body.selectedCodes,
            });
            let started = false;
            if (body.autoStart) {
              const settings = db.getSettings();
              const apiKey = settings.torve_api_key?.trim() || "";
              const baseUrl =
                settings.torve_api_base_url?.trim() ||
                "https://api.torveai.com/v1";
              if (!apiKey) {
                return jsonResponse(
                  {
                    ok: false,
                    error:
                      "Torve API key is not configured. Save it in Settings first.",
                    run: created.run,
                    testCases: created.testCases,
                    preview: created.preview,
                    started: false,
                  },
                  400
                );
              }
              if (runController.getState().controlState === "running") {
                return jsonResponse(
                  {
                    ok: false,
                    error: "Another run is already active.",
                    run: created.run,
                    testCases: created.testCases,
                    preview: created.preview,
                    started: false,
                  },
                  409
                );
              }
              const transport = new VercelTorveTransport({ baseUrl, apiKey });
              const router = new TorveModelRouter({
                db,
                catalog,
                transport,
                hub,
              });
              activeRunId = created.run.id;
              started = true;
              void auditRunner
                .run({ runId: created.run.id, router })
                .catch((err) => {
                  hub.broadcast({
                    type: "log:entry",
                    timestamp: new Date().toISOString(),
                    payload: {
                      level: "error",
                      source: "audit-runner",
                      message: err instanceof Error ? err.message : String(err),
                      runId: created.run.id,
                    },
                  });
                });
            }
            return jsonResponse({
              ok: true,
              run: created.run,
              testCases: created.testCases,
              preview: created.preview,
              started,
            });
          })
          .catch((err) =>
            jsonResponse(
              {
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              },
              500
            )
          );
      }

      if (url.pathname === "/api/runs/active/state" && method === "GET") {
        const state = runController.getState();
        const allSessions = [
          ...browserPool.listSessions(),
          ...(activeOsPreview ? [activeOsPreview.getSessionInfo()] : []),
        ];
        return jsonResponse({
          ok: true,
          activeRunId: state.activeRunId ?? activeRunId,
          controlState: state.controlState,
          focusedSessionId:
            focusedOsSessionId ?? browserPool.getFocusedSessionId(),
          sessions: allSessions,
        });
      }

      // POST /api/runs/:id/start
      const startRunMatch = url.pathname.match(/^\/api\/runs\/([^/]+)\/start$/);
      if (startRunMatch && method === "POST") {
        const targetRunId = decodeURIComponent(startRunMatch[1]);
        const run = db.getRun(targetRunId);
        if (!run) {
          return jsonResponse({ ok: false, error: "Run not found." }, 404);
        }
        if (runController.getState().controlState === "running") {
          return jsonResponse(
            { ok: false, error: "Another run is already active." },
            409
          );
        }
        const settings = db.getSettings();
        const apiKey = settings.torve_api_key?.trim() || "";
        const baseUrl =
          settings.torve_api_base_url?.trim() || "https://api.torveai.com/v1";
        if (!apiKey) {
          return jsonResponse(
            {
              ok: false,
              error: "Torve API key is not configured. Save it in Settings first.",
            },
            400
          );
        }
        const transport = new VercelTorveTransport({ baseUrl, apiKey });
        const router = new TorveModelRouter({ db, catalog, transport, hub });
        activeRunId = targetRunId;
        void auditRunner.run({ runId: targetRunId, router }).catch((err) => {
          hub.broadcast({
            type: "log:entry",
            timestamp: new Date().toISOString(),
            payload: {
              level: "error",
              source: "audit-runner",
              message: err instanceof Error ? err.message : String(err),
              runId: targetRunId,
            },
          });
        });
        return jsonResponse({
          ok: true,
          runId: targetRunId,
          status: "running",
        });
      }

      // GET /api/runs/:id/replay
      const replayMatch = url.pathname.match(/^\/api\/runs\/([^/]+)\/replay$/);
      if (replayMatch && method === "GET") {
        const targetRunId = decodeURIComponent(replayMatch[1]);
        const run = db.getRun(targetRunId);
        if (!run) {
          return jsonResponse({ ok: false, error: "Run not found." }, 404);
        }
        return jsonResponse({
          ok: true,
          replay: buildReplayTimeline(db, targetRunId),
        });
      }

      // GET /api/runs/:id/export?format=html|json|md
      const exportMatch = url.pathname.match(/^\/api\/runs\/([^/]+)\/export$/);
      if (exportMatch && method === "GET") {
        const targetRunId = decodeURIComponent(exportMatch[1]);
        const rawFmt = url.searchParams.get("format") ?? "html";
        const parsedFmt = ExportFormatSchema.safeParse(rawFmt);
        if (!parsedFmt.success) {
          return jsonResponse(
            { ok: false, error: "Invalid format. Expected html, json, or md." },
            400
          );
        }
        return exportRunReport({
          db,
          evidenceStore,
          runId: targetRunId,
          format: parsedFmt.data,
        })
          .then(
            (res) =>
              new Response(res.content, {
                status: 200,
                headers: {
                  "Content-Type": res.mimeType,
                  "Content-Disposition": `attachment; filename="${res.filename}"`,
                  ...CORS_HEADERS,
                },
              })
          )
          .catch((err) =>
            jsonResponse(
              {
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              },
              404
            )
          );
      }

      // POST /api/runs/:id/export/save
      const exportSaveMatch = url.pathname.match(
        /^\/api\/runs\/([^/]+)\/export\/save$/
      );
      if (exportSaveMatch && method === "POST") {
        const targetRunId = decodeURIComponent(exportSaveMatch[1]);
        return req
          .json()
          .then(async (payload: unknown) => {
            const body = (payload ?? {}) as {
              format?: string;
              outputDir?: string;
            };
            const parsedFmt = ExportFormatSchema.safeParse(body.format ?? "html");
            if (!parsedFmt.success) {
              return jsonResponse(
                { ok: false, error: "Invalid format." },
                400
              );
            }
            const exported = await exportRunReport({
              db,
              evidenceStore,
              runId: targetRunId,
              format: parsedFmt.data,
            });
            const outDir = body.outputDir?.trim()
              ? resolve(body.outputDir.trim())
              : join(dirname(db.dbPath), "exports");
            if (!existsSync(outDir)) {
              mkdirSync(outDir, { recursive: true });
            }
            const filePath = join(outDir, exported.filename);
            writeFileSync(filePath, exported.content, "utf8");
            return jsonResponse({
              ok: true,
              filePath,
              bytes: Buffer.byteLength(exported.content, "utf8"),
            });
          })
          .catch((err) =>
            jsonResponse(
              {
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              },
              500
            )
          );
      }

      // GET /api/runs/:id/analysis
      const analysisMatch = url.pathname.match(
        /^\/api\/runs\/([^/]+)\/analysis$/
      );
      if (analysisMatch && method === "GET") {
        const targetRunId = decodeURIComponent(analysisMatch[1]);
        const run = db.getRun(targetRunId);
        if (!run) {
          return jsonResponse({ ok: false, error: "Run not found." }, 404);
        }
        const testCases = db.listTestCases(targetRunId);
        const evidence = evidenceStore.listByRun(targetRunId);
        const cached = db.getRunAnalysis(targetRunId);
        if (cached) {
          return jsonResponse({
            ok: true,
            run,
            analysis: cached,
            testCases,
            evidence,
          });
        }
        const scoreBreakdown = calculateScoreBreakdown(testCases, evidence);
        const traceability = buildRequirementTraceability([], testCases);
        return correlateRootCauses({
          runId: targetRunId,
          config: {
            projectName: run.project_name,
            targetType: run.target_type,
            executionMode: run.execution_mode,
            modelPreset: run.model_preset,
            maxParallelAgents: 4,
            credentials: [],
          },
          testCases,
          evidenceList: evidence,
          scoreBreakdown,
          traceability,
        }).then((analysis) =>
          jsonResponse({ ok: true, run, analysis, testCases, evidence })
        );
      }

      // POST /api/runs/:id/rescore
      const rescoreMatch = url.pathname.match(
        /^\/api\/runs\/([^/]+)\/rescore$/
      );
      if (rescoreMatch && method === "POST") {
        const targetRunId = decodeURIComponent(rescoreMatch[1]);
        const run = db.getRun(targetRunId);
        if (!run) {
          return jsonResponse({ ok: false, error: "Run not found." }, 404);
        }
        const testCases = db.listTestCases(targetRunId);
        const evidence = evidenceStore.listByRun(targetRunId);
        const scoreBreakdown = calculateScoreBreakdown(testCases, evidence);
        const traceability = buildRequirementTraceability([], testCases);
        return correlateRootCauses({
          runId: targetRunId,
          config: {
            projectName: run.project_name,
            targetType: run.target_type,
            executionMode: run.execution_mode,
            modelPreset: run.model_preset,
            maxParallelAgents: 4,
            credentials: [],
          },
          testCases,
          evidenceList: evidence,
          scoreBreakdown,
          traceability,
        }).then((analysis) => {
          db.saveRunAnalysis(analysis);
          db.db
            .prepare("UPDATE runs SET score = ?, release_gate = ? WHERE id = ?")
            .run(
              scoreBreakdown.finalScore,
              scoreBreakdown.releaseGate,
              targetRunId
            );
          return jsonResponse({ ok: true, analysis });
        });
      }

      // GET /api/runs/:id/evidence
      const runEvidenceMatch = url.pathname.match(
        /^\/api\/runs\/([^/]+)\/evidence$/
      );
      if (runEvidenceMatch && method === "GET") {
        const targetRunId = decodeURIComponent(runEvidenceMatch[1]);
        return jsonResponse({
          ok: true,
          evidence: evidenceStore.listByRun(targetRunId),
        });
      }

      if (url.pathname === "/api/cache/stats" && method === "GET") {
        return jsonResponse({ ok: true, stats: actionCache.getStats() });
      }

      if (url.pathname === "/api/cache" && method === "DELETE") {
        actionCache.clearAll();
        return jsonResponse({ ok: true });
      }

      const delCacheMatch = url.pathname.match(/^\/api\/cache\/([^/]+)$/);
      if (delCacheMatch && method === "DELETE") {
        const key = decodeURIComponent(delCacheMatch[1]);
        const deleted = actionCache.deleteEntry(key);
        return jsonResponse({ ok: deleted }, deleted ? 200 : 404);
      }

      // GET /api/evidence/:id/trace-summary
      const traceSumMatch = url.pathname.match(
        /^\/api\/evidence\/([^/]+)\/trace-summary$/
      );
      if (traceSumMatch && method === "GET") {
        const evId = decodeURIComponent(traceSumMatch[1]);
        const record = evidenceStore.getById(evId);
        if (!record || record.type !== "playwright_trace") {
          return jsonResponse(
            { ok: false, error: "Trace evidence not found." },
            404
          );
        }
        try {
          const summary = parseTraceSummary(record.file_path, record.id);
          return jsonResponse({ ok: true, summary });
        } catch (err) {
          return jsonResponse(
            {
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            },
            500
          );
        }
      }

      // GET /api/evidence/:id/file
      const evFileMatch = url.pathname.match(/^\/api\/evidence\/([^/]+)\/file$/);
      if (evFileMatch && method === "GET") {
        const evId = decodeURIComponent(evFileMatch[1]);
        const record = evidenceStore.getById(evId);
        if (!record) {
          return jsonResponse({ ok: false, error: "Evidence not found." }, 404);
        }
        const artifact = evidenceStore.readArtifactFile(record);
        if (!artifact) {
          return jsonResponse(
            { ok: false, error: "Evidence file missing." },
            404
          );
        }
        const headers: Record<string, string> = {
          "Content-Type": artifact.mimeType,
          ...CORS_HEADERS,
        };
        if (record.type === "playwright_trace") {
          headers["Content-Disposition"] = `attachment; filename="${record.id}.zip"`;
        }
        return new Response(new Uint8Array(artifact.buffer), {
          status: 200,
          headers,
        });
      }

      // POST /api/runs/:id/(pause|resume|abort)
      const controlMatch = url.pathname.match(
        /^\/api\/runs\/([^/]+)\/(pause|resume|abort)$/
      );
      if (controlMatch && method === "POST") {
        const targetId = decodeURIComponent(controlMatch[1]);
        const action = controlMatch[2];
        if (action === "pause") {
          return jsonResponse({
            ok: runController.pause(targetId),
            state: runController.getState(),
          });
        }
        if (action === "resume") {
          return jsonResponse({
            ok: runController.resume(targetId),
            state: runController.getState(),
          });
        }
        const aborted = runController.abort(targetId);
        return demoSwarm
          .stop()
          .catch(() => {})
          .then(() => browserPool.closeAll())
          .then(() =>
            jsonResponse({
              ok: aborted,
              state: runController.getState(),
            })
          );
      }

      if (url.pathname === "/api/settings" && method === "GET") {
        return jsonResponse({
          ok: true,
          settings: db.getSettings(),
          entries: db.getSettingEntries(),
        });
      }

      if (url.pathname === "/api/settings" && method === "POST") {
        return req
          .json()
          .then((payload: unknown) => {
            const parsed = SettingsUpdateSchema.safeParse(payload);
            if (!parsed.success) {
              return jsonResponse(
                {
                  ok: false,
                  error: "Invalid settings payload. Expected Record<string, string>.",
                  issues: parsed.error.issues,
                },
                400
              );
            }
            const settings = db.setSettings(parsed.data);
            hub.broadcast({
              type: "log:entry",
              timestamp: new Date().toISOString(),
              payload: {
                level: "info",
                source: "settings",
                message: `Updated ${Object.keys(parsed.data).length} setting(s).`,
                runId: activeRunId,
              },
            });
            return jsonResponse({ ok: true, settings });
          })
          .catch(() =>
            jsonResponse({ ok: false, error: "Invalid JSON body." }, 400)
          );
      }

      if (url.pathname === "/api/runs" && method === "GET") {
        const limitParam = Number(url.searchParams.get("limit") ?? "50");
        const limit =
          Number.isFinite(limitParam) && limitParam > 0
            ? Math.min(limitParam, 200)
            : 50;
        return jsonResponse({
          ok: true,
          runs: db.listRuns(limit),
        });
      }

      if (url.pathname === "/api/runs/discover" && method === "POST") {
        return req
          .json()
          .then(async (payload: unknown) => {
            const body = (payload ?? {}) as {
              repoPath?: string;
              targetUrl?: string;
              dbUrl?: string;
              prdText?: string;
              prdFilePath?: string;
              targetType?: "web" | "api" | "extension" | "cli" | "desktop";
              skipCache?: boolean;
            };
            const discovery = await runDiscovery({
              repoPath: body.repoPath,
              targetUrl: body.targetUrl,
              dbUrl: body.dbUrl,
              prdText: body.prdText,
              prdFilePath: body.prdFilePath,
              targetType: body.targetType,
              skipCache: body.skipCache,
              db,
            });
            return jsonResponse({ ok: true, discovery });
          })
          .catch((err) =>
            jsonResponse(
              {
                ok: false,
                error: err instanceof Error ? err.message : "Discovery failed.",
              },
              400
            )
          );
      }

      if (url.pathname === "/api/runs/plan" && method === "POST") {
        return req
          .json()
          .then(async (payload: unknown) => {
            const body = (payload ?? {}) as {
              config?: unknown;
              discovery?: unknown;
              dryRunTemplate?: boolean;
            };
            const parsedConfig = AuditConfigSchema.safeParse(
              body.config ?? payload
            );
            if (!parsedConfig.success) {
              return jsonResponse(
                {
                  ok: false,
                  error: "Invalid AuditConfig payload.",
                  issues: parsedConfig.error.issues,
                },
                400
              );
            }
            const config = parsedConfig.data;

            let discovery;
            if (body.discovery) {
              const parsedDisc = DiscoveryResultSchema.safeParse(body.discovery);
              if (parsedDisc.success) {
                discovery = parsedDisc.data;
              }
            }
            if (!discovery) {
              discovery = await runDiscovery({
                repoPath: config.repoPath,
                targetUrl: config.targetUrl,
                dbUrl: config.dbUrl,
                prdText: config.prdText,
                prdFilePath: config.prdFilePath,
                targetType: config.targetType,
                db,
              });
            }

            const settings = db.getSettings();
            const apiKey = settings.torve_api_key?.trim() || "";
            const baseUrl =
              settings.torve_api_base_url?.trim() ||
              "https://api.torveai.com/v1";

            let router: TorveModelRouter | undefined;
            if (!body.dryRunTemplate) {
              if (!apiKey) {
                return jsonResponse(
                  {
                    ok: false,
                    error:
                      "Torve API key is not configured. Save it in Settings or pass { dryRunTemplate: true }.",
                    needsApiKey: true,
                  },
                  400
                );
              }
              const transport = new VercelTorveTransport({ baseUrl, apiKey });
              router = new TorveModelRouter({ db, catalog, transport, hub });
            }

            try {
              const result = await generateMasterTestPlan({
                config,
                discovery,
                router,
                db,
                hub,
                dryRunTemplate: body.dryRunTemplate,
              });
              activeRunId = result.run.id;
              return jsonResponse({
                ok: true,
                run: result.run,
                discovery,
                testCases: result.testCases,
                plan: result.plan,
                warnings: result.warnings,
                brokenCycles: result.brokenCycles,
              });
            } catch (err) {
              if (err instanceof ExecutionModePolicyError) {
                return jsonResponse(
                  {
                    ok: false,
                    error: err.message,
                    warnings: err.warnings,
                    requiresConfirmation: err.requiresConfirmation,
                  },
                  409
                );
              }
              throw err;
            }
          })
          .catch((err) =>
            jsonResponse(
              {
                ok: false,
                error:
                  err instanceof Error ? err.message : "Plan generation failed.",
              },
              500
            )
          );
      }

      // GET /api/runs/:id
      const runDetailMatch = url.pathname.match(/^\/api\/runs\/([^/]+)$/);
      if (runDetailMatch && method === "GET") {
        const runId = decodeURIComponent(runDetailMatch[1]);
        const run = db.getRun(runId);
        if (!run) {
          return jsonResponse({ ok: false, error: "Run not found." }, 404);
        }
        return jsonResponse({
          ok: true,
          run,
          testCases: db.listTestCases(runId),
          evidenceCount: db.countEvidence(runId),
        });
      }

      // POST /api/runs/:id/test-cases
      const addTcMatch = url.pathname.match(
        /^\/api\/runs\/([^/]+)\/test-cases$/
      );
      if (addTcMatch && method === "POST") {
        const runId = decodeURIComponent(addTcMatch[1]);
        const run = db.getRun(runId);
        if (!run) {
          return jsonResponse({ ok: false, error: "Run not found." }, 404);
        }
        return req
          .json()
          .then((payload: unknown) => {
            const parsed = CustomTestCaseInputSchema.safeParse(payload);
            if (!parsed.success) {
              return jsonResponse(
                {
                  ok: false,
                  error: "Invalid test case payload.",
                  issues: parsed.error.issues,
                },
                400
              );
            }
            const input = parsed.data;
            const existing = db.listTestCases(runId);
            const code =
              input.code?.trim() ||
              `TC_CUSTOM_${String(existing.length + 1).padStart(3, "0")}`;
            const tcId = `tc_${randomUUID().slice(0, 8)}`;

            db.db
              .prepare(
                `INSERT INTO test_cases (
                  id, run_id, code, category, title, agent_type, priority,
                  steps_json, expected, actual, status, severity, duration_ms,
                  depends_on_json, requirement_ids_json, requires_destructive, target_route
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'pending', NULL, NULL, ?, ?, ?, ?)`
              )
              .run(
                tcId,
                runId,
                code,
                input.category,
                input.title,
                input.agentType,
                input.priority,
                JSON.stringify(input.steps),
                input.expected,
                JSON.stringify(input.dependsOn),
                JSON.stringify(input.requirementIds),
                input.requiresDestructive ? 1 : 0,
                input.targetRoute ?? null
              );

            const created = db
              .listTestCases(runId)
              .find((tc) => tc.id === tcId);
            return jsonResponse({ ok: true, testCase: created }, 201);
          })
          .catch(() =>
            jsonResponse({ ok: false, error: "Invalid JSON body." }, 400)
          );
      }

      // PATCH / DELETE /api/runs/:id/test-cases/:tcId
      const tcItemMatch = url.pathname.match(
        /^\/api\/runs\/([^/]+)\/test-cases\/([^/]+)$/
      );
      if (tcItemMatch && (method === "PATCH" || method === "DELETE")) {
        const runId = decodeURIComponent(tcItemMatch[1]);
        const tcId = decodeURIComponent(tcItemMatch[2]);

        if (method === "DELETE") {
          const info = db.db
            .prepare("DELETE FROM test_cases WHERE id = ? AND run_id = ?")
            .run(tcId, runId);
          if (info.changes === 0) {
            return jsonResponse(
              { ok: false, error: "Test case not found." },
              404
            );
          }
          return jsonResponse({ ok: true, deletedId: tcId });
        }

        return req
          .json()
          .then((payload: unknown) => {
            const parsed = TestCasePatchSchema.safeParse(payload);
            if (!parsed.success) {
              return jsonResponse(
                {
                  ok: false,
                  error: "Invalid test case patch payload.",
                  issues: parsed.error.issues,
                },
                400
              );
            }
            const patch = parsed.data;
            const sets: string[] = [];
            const values: Array<string | number | null> = [];

            if (patch.title !== undefined) {
              sets.push("title = ?");
              values.push(patch.title);
            }
            if (patch.steps !== undefined) {
              sets.push("steps_json = ?");
              values.push(JSON.stringify(patch.steps));
            }
            if (patch.expected !== undefined) {
              sets.push("expected = ?");
              values.push(patch.expected);
            }
            if (patch.priority !== undefined) {
              sets.push("priority = ?");
              values.push(patch.priority);
            }
            if (patch.status !== undefined) {
              sets.push("status = ?");
              values.push(patch.status);
            }
            if (patch.category !== undefined) {
              sets.push("category = ?");
              values.push(patch.category);
            }
            if (patch.agentType !== undefined) {
              sets.push("agent_type = ?");
              values.push(patch.agentType);
            }
            if (patch.targetRoute !== undefined) {
              sets.push("target_route = ?");
              values.push(patch.targetRoute);
            }
            if (patch.requiresDestructive !== undefined) {
              sets.push("requires_destructive = ?");
              values.push(patch.requiresDestructive ? 1 : 0);
            }

            if (sets.length === 0) {
              return jsonResponse({ ok: false, error: "No fields to update." }, 400);
            }

            values.push(tcId, runId);
            const info = db.db
              .prepare(
                `UPDATE test_cases SET ${sets.join(", ")} WHERE id = ? AND run_id = ?`
              )
              .run(...values);
            if (info.changes === 0) {
              return jsonResponse(
                { ok: false, error: "Test case not found." },
                404
              );
            }
            const updated = db
              .listTestCases(runId)
              .find((tc) => tc.id === tcId);
            return jsonResponse({ ok: true, testCase: updated });
          })
          .catch(() =>
            jsonResponse({ ok: false, error: "Invalid JSON body." }, 400)
          );
      }

      if (url.pathname === "/api/models/refresh" && method === "POST") {
        return req
          .json()
          .catch(() => ({}))
          .then(async (payload: unknown) => {
            const body = (payload ?? {}) as {
              baseUrl?: string;
              apiKey?: string;
            };
            const settings = db.getSettings();
            const baseUrl =
              body.baseUrl?.trim() ||
              settings.torve_api_base_url ||
              "https://api.torveai.com/v1";
            const apiKey =
              body.apiKey?.trim() || settings.torve_api_key || "";
            const models = await catalog.fetchLiveModels(baseUrl, apiKey);
            return jsonResponse({
              ok: true,
              models,
              totalCount: models.length,
              source: "live" as const,
              fetchedAt: new Date().toISOString(),
            });
          })
          .catch((err) =>
            jsonResponse(
              {
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              },
              502
            )
          );
      }

      if (url.pathname === "/api/models" && method === "GET") {
        const refresh = url.searchParams.get("refresh") === "1";
        const q = url.searchParams.get("q") ?? "";
        const visionOnly = url.searchParams.get("vision") === "1";
        const dealsOnly = url.searchParams.get("deals") === "1";
        return catalog
          .getModels({ refresh })
          .then(({ models, source, fetchedAt }) => {
            const filtered =
              q || visionOnly || dealsOnly
                ? catalog.searchModels(q, { visionOnly, dealsOnly }, models)
                : models;
            return jsonResponse({
              ok: true,
              models: filtered,
              totalCount: models.length,
              source,
              fetchedAt,
            });
          })
          .catch((err) =>
            jsonResponse(
              {
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              },
              500
            )
          );
      }

      if (url.pathname === "/api/models/presets" && method === "GET") {
        const raw = db.getSettings()[MODEL_PRESETS_KEY];
        let presets = DEFAULT_MODEL_PRESETS;
        if (raw) {
          try {
            const parsed = ModelPresetsConfigSchema.safeParse(JSON.parse(raw));
            if (parsed.success) {
              presets = parsed.data;
            }
          } catch {
            presets = DEFAULT_MODEL_PRESETS;
          }
        }
        return jsonResponse({ ok: true, presets });
      }

      if (url.pathname === "/api/models/presets" && method === "POST") {
        return req
          .json()
          .then((payload: unknown) => {
            const parsed = ModelPresetsConfigSchema.safeParse(payload);
            if (!parsed.success) {
              return jsonResponse(
                {
                  ok: false,
                  error: "Invalid model presets payload.",
                  issues: parsed.error.issues,
                },
                400
              );
            }
            db.setSettings({
              [MODEL_PRESETS_KEY]: JSON.stringify(parsed.data),
            });
            hub.broadcast({
              type: "log:entry",
              timestamp: new Date().toISOString(),
              payload: {
                level: "info",
                source: "models",
                message: "Updated Torve model routing presets.",
                runId: activeRunId,
              },
            });
            return jsonResponse({ ok: true, presets: parsed.data });
          })
          .catch(() =>
            jsonResponse({ ok: false, error: "Invalid JSON body." }, 400)
          );
      }

      if (url.pathname === "/api/models/test" && method === "POST") {
        return req
          .json()
          .catch(() => ({}))
          .then(async (payload: unknown) => {
            const parsed = ModelTestRequestSchema.safeParse(payload);
            const body = parsed.success ? parsed.data : {};
            const settings = db.getSettings();
            const baseUrl =
              body.baseUrl?.trim() ||
              settings.torve_api_base_url ||
              "https://api.torveai.com/v1";
            const apiKey = body.apiKey?.trim() || settings.torve_api_key || "";
            const modelId =
              body.modelId?.trim() ||
              DEFAULT_MODEL_PRESETS.eco.browser_fast.primary;

            if (!apiKey) {
              const resp: ModelTestResponse = {
                ok: false,
                latencyMs: 0,
                modelId,
                error: "Torve API key is empty.",
              };
              return jsonResponse(resp, 400);
            }

            const start = Date.now();
            try {
              const transport = new VercelTorveTransport({
                baseUrl,
                apiKey,
                maxRetries: 0,
                defaultTimeoutMs: 25_000,
              });
              const res = await transport.generate({
                modelId,
                messages: [{ role: "user", content: "Reply with exactly: OK" }],
                maxTokens: 64,
              });
              const resp: ModelTestResponse = {
                ok: true,
                latencyMs: res.latencyMs,
                modelId,
                reply: res.text.trim(),
              };
              return jsonResponse(resp);
            } catch (err) {
              const resp: ModelTestResponse = {
                ok: false,
                latencyMs: Date.now() - start,
                modelId,
                error: err instanceof Error ? err.message : String(err),
              };
              return jsonResponse(resp, 502);
            }
          });
      }

      if (url.pathname === "/api/mcp/servers" && method === "GET") {
        return jsonResponse({ ok: true, servers: mcpHost.listConfigs() });
      }

      if (url.pathname === "/api/mcp/servers" && method === "POST") {
        return req
          .json()
          .then((payload: unknown) => {
            const parsed = z.array(McpServerConfigSchema).safeParse(
              (payload as { servers?: unknown })?.servers ?? payload
            );
            if (!parsed.success) {
              return jsonResponse(
                {
                  ok: false,
                  error: "Invalid MCP server configuration list.",
                  issues: parsed.error.issues,
                },
                400
              );
            }
            const servers = mcpHost.saveConfigs(parsed.data);
            return jsonResponse({ ok: true, servers });
          })
          .catch(() =>
            jsonResponse({ ok: false, error: "Invalid JSON body." }, 400)
          );
      }

      if (url.pathname === "/api/mcp/servers/test" && method === "POST") {
        return req
          .json()
          .then(async (payload: unknown) => {
            const parsed = McpServerConfigSchema.safeParse(payload);
            if (!parsed.success) {
              return jsonResponse(
                {
                  ok: false,
                  error: "Invalid MCP server configuration.",
                  issues: parsed.error.issues,
                },
                400
              );
            }
            const result = await mcpHost.testConnection(parsed.data);
            return jsonResponse(result, result.ok ? 200 : 502);
          })
          .catch(() =>
            jsonResponse({ ok: false, error: "Invalid JSON body." }, 400)
          );
      }

      // GET /api/system/doctor
      if (url.pathname === "/api/system/doctor" && method === "GET") {
        return runSystemDoctor({ db, version: CORE_VERSION })
          .then((report) => jsonResponse({ ok: true, report }))
          .catch((err) =>
            jsonResponse(
              {
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              },
              500
            )
          );
      }

      // GET /api/runs/:id/handoff
      const handoffMatch = url.pathname.match(/^\/api\/runs\/([^/]+)\/handoff$/);
      if (handoffMatch && method === "GET") {
        const targetRunId = decodeURIComponent(handoffMatch[1]);
        const rawFmt = url.searchParams.get("format") ?? "prompt";
        const rawTarget = url.searchParams.get("target") ?? "generic";
        const rawPriorities = url.searchParams.get("priorities") ?? "P0,P1,P2";

        const fmtParsed = HandoffFormatSchema.safeParse(rawFmt);
        const targetParsed = HandoffTargetAgentSchema.safeParse(rawTarget);
        if (!fmtParsed.success || !targetParsed.success) {
          return jsonResponse(
            { ok: false, error: "Invalid format or target agent parameter." },
            400
          );
        }
        const priorities = rawPriorities
          .split(",")
          .map((p) => p.trim().toUpperCase())
          .filter((p): p is "P0" | "P1" | "P2" =>
            p === "P0" || p === "P1" || p === "P2"
          );

        return buildFixHandoff({
          db,
          evidenceStore,
          runId: targetRunId,
          targetAgent: targetParsed.data,
          priorities: priorities.length > 0 ? priorities : ["P0", "P1", "P2"],
        })
          .then((pack) => jsonResponse({ ok: true, format: fmtParsed.data, pack }))
          .catch((err) =>
            jsonResponse(
              {
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              },
              404
            )
          );
      }

      // POST /api/runs/:id/handoff/save
      const handoffSaveMatch = url.pathname.match(
        /^\/api\/runs\/([^/]+)\/handoff\/save$/
      );
      if (handoffSaveMatch && method === "POST") {
        const targetRunId = decodeURIComponent(handoffSaveMatch[1]);
        return req
          .json()
          .catch(() => ({}))
          .then(async (payload: unknown) => {
            const body = (payload ?? {}) as {
              format?: string;
              targetAgent?: string;
              priorities?: Array<"P0" | "P1" | "P2">;
              destination?: "exports" | "repo";
            };
            const fmtParsed = HandoffFormatSchema.safeParse(
              body.format ?? "prompt"
            );
            const targetParsed = HandoffTargetAgentSchema.safeParse(
              body.targetAgent ?? "generic"
            );
            if (!fmtParsed.success || !targetParsed.success) {
              return jsonResponse(
                { ok: false, error: "Invalid format or targetAgent." },
                400
              );
            }
            const run = db.getRun(targetRunId);
            if (!run) {
              return jsonResponse({ ok: false, error: "Run not found." }, 404);
            }
            const pack = await buildFixHandoff({
              db,
              evidenceStore,
              runId: targetRunId,
              targetAgent: targetParsed.data,
              priorities: body.priorities ?? ["P0", "P1", "P2"],
            });
            const dest = body.destination ?? "exports";
            const allowedRoot =
              dest === "repo" && run.repo_path && existsSync(run.repo_path)
                ? resolve(run.repo_path)
                : join(dirname(db.dbPath), "exports");
            const saved = saveFixHandoffToDisk({
              pack,
              format: fmtParsed.data,
              outputDir: allowedRoot,
              allowedRoot,
            });
            return jsonResponse({ ok: true, ...saved });
          })
          .catch((err) =>
            jsonResponse(
              {
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              },
              500
            )
          );
      }

      // Production static UI serving (SPA fallback)
      if (
        method === "GET" &&
        staticUiDir &&
        !url.pathname.startsWith("/api/") &&
        url.pathname !== "/ws" &&
        url.pathname !== "/health"
      ) {
        const reqPath = decodeURIComponent(url.pathname).replace(/^\/+/, "");
        const candidate = resolve(staticUiDir, reqPath || "index.html");
        const rel = relative(staticUiDir, candidate);
        if (!rel.startsWith("..") && !isAbsolute(rel)) {
          let filePath: string | null = null;
          if (existsSync(candidate) && statSync(candidate).isFile()) {
            filePath = candidate;
          } else {
            const indexFallback = join(staticUiDir, "index.html");
            if (existsSync(indexFallback)) {
              filePath = indexFallback;
            }
          }
          if (filePath) {
            const mime =
              STATIC_MIME[extname(filePath).toLowerCase()] ??
              "application/octet-stream";
            const buf = readFileSync(filePath);
            return new Response(new Uint8Array(buf), {
              status: 200,
              headers: {
                "Content-Type": mime,
                ...CORS_HEADERS,
              },
            });
          }
        }
      }

      return jsonResponse({ ok: false, error: "Not found" }, 404);
    },

    websocket: {
      open(ws) {
        hub.add(ws);
        hub.send(ws, {
          type: "core:ready",
          timestamp: new Date().toISOString(),
          payload: {
            version: CORE_VERSION,
            sqlite: db.isConnected() ? "connected" : "disconnected",
            activeRunId,
            connectedClients: hub.size,
          },
        });
      },
      message(ws, message) {
        hub.handleMessage(ws, message);
      },
      close(ws) {
        hub.remove(ws);
      },
    },
  });

  return {
    server,
    hub,
    browserPool,
    evidenceStore,
    mcpHost,
    auditRunner,
    runController,
    demoSwarm,
    host,
    port: server.port ?? port,
    setActiveRunId(id: string | null) {
      activeRunId = id;
    },
    stop() {
      activeOsPreview?.stop();
      activeOsPreview = null;
      void demoSwarm.stop();
      void browserPool.closeAll();
      hub.closeAll();
      server.stop(true);
    },
  };
}
