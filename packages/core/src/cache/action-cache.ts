import { createHash } from "node:crypto";
import type {
  ActionCacheEntry,
  ActionCacheStats,
  AuditConfig,
  CachedSelector,
  TestCaseRecord,
} from "@torve-qa/shared";
import { navigate, waitForSettled } from "../browser/actions";
import { extractDomTree, type InteractiveElement } from "../browser/dom-tree";
import type { BrowserSession } from "../browser/pool";
import type { DbContext } from "../db/client";
import type { WsHub } from "../ws/hub";

export function normalizeUrlPattern(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const segments = parsed.pathname
      .split("/")
      .map((seg) => {
        if (!seg) return seg;
        // UUID
        if (
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
            seg
          )
        ) {
          return ":id";
        }
        // Purely numeric ID
        if (/^\d+$/.test(seg)) return ":id";
        // Hex hash >= 8 chars
        if (/^[0-9a-f]{8,}$/i.test(seg) && /\d/.test(seg)) return ":id";
        return seg;
      })
      .join("/");
    return `${parsed.origin}${segments || "/"}`;
  } catch {
    return rawUrl.split("?")[0].split("#")[0];
  }
}

export function buildActionCacheKey(
  urlPattern: string,
  actionType: "click" | "type" | "select",
  intent: string
): string {
  const normIntent = intent.trim().toLowerCase().replace(/\s+/g, " ");
  return createHash("sha256")
    .update(`${urlPattern}|${actionType}|${normIntent}`)
    .digest("hex")
    .slice(0, 24);
}

export function buildFlowKey(projectName: string, testCaseCode: string): string {
  return createHash("sha256")
    .update(`${projectName.trim().toLowerCase()}|${testCaseCode.trim().toUpperCase()}`)
    .digest("hex")
    .slice(0, 24);
}

export interface RecordedFlowStep {
  kind: "navigate" | "click" | "type" | "fill_credential" | "select";
  url?: string;
  intent: string;
  value?: string;
  role?: string;
  field?: "email" | "username" | "password";
}

export interface FlowAssertions {
  expectedFinalUrlPattern: string;
  maxConsoleErrors: number;
  maxServerErrors: number;
  allowErrors?: boolean;
}

export interface CachedActionResult {
  hit: boolean;
  healed: boolean;
  stale?: boolean;
  zeroToken?: boolean;
  healMethod?: "heuristic";
  selector?: CachedSelector;
  healedSelector?: CachedSelector;
  error?: string;
}

export interface FlowReplayResult {
  replayed: boolean;
  status?: "pass";
  healedCount: number;
  stepsExecuted: number;
  zeroToken: boolean;
  reason?: string;
}

export function elementToCachedSelector(el: InteractiveElement): CachedSelector {
  const idMatch = el.selectorHint.startsWith("#")
    ? el.selectorHint.slice(1)
    : undefined;
  return {
    css: el.selectorHint,
    id: idMatch,
    name: el.name,
    placeholder: el.placeholder,
    role: el.role ?? (el.tag === "button" ? "button" : el.tag === "a" ? "link" : undefined),
    accessibleName: el.text || el.placeholder || el.name,
    tagName: el.tag,
    textSnippet: el.text ? el.text.slice(0, 60) : undefined,
    lastRect: {
      x: el.rect.x,
      y: el.rect.y,
      width: el.rect.width,
      height: el.rect.height,
    },
  };
}

function scoreHeuristicCandidate(
  cached: CachedSelector,
  candidate: InteractiveElement
): number {
  let score = 0;
  let maxWeight = 0;

  const norm = (s?: string) => (s ?? "").trim().toLowerCase();

  // Tag match
  if (cached.tagName) {
    maxWeight += 0.2;
    if (norm(cached.tagName) === norm(candidate.tag)) score += 0.2;
  }

  // Exact accessible name / text match (strongest signal!)
  const cachedText = norm(cached.accessibleName || cached.textSnippet);
  const candText = norm(candidate.text || candidate.placeholder || candidate.name);
  if (cachedText) {
    maxWeight += 0.45;
    if (candText === cachedText) {
      score += 0.45;
    } else if (
      candText &&
      (candText.includes(cachedText) || cachedText.includes(candText))
    ) {
      score += 0.3;
    }
  }

  // Name / placeholder match
  if (cached.name) {
    maxWeight += 0.2;
    if (norm(cached.name) === norm(candidate.name)) score += 0.2;
  }
  if (cached.placeholder) {
    maxWeight += 0.2;
    if (norm(cached.placeholder) === norm(candidate.placeholder)) score += 0.2;
  }

  // Role match
  if (cached.role) {
    maxWeight += 0.15;
    const candRole = candidate.role ?? (candidate.tag === "button" ? "button" : candidate.tag === "a" ? "link" : "");
    if (norm(cached.role) === norm(candRole)) score += 0.15;
  }

  // Proximity to last known bounding rect
  if (cached.lastRect) {
    maxWeight += 0.1;
    const dist = Math.hypot(
      candidate.rect.cx - (cached.lastRect.x + cached.lastRect.width / 2),
      candidate.rect.cy - (cached.lastRect.y + cached.lastRect.height / 2)
    );
    if (dist < 120) score += 0.1;
    else if (dist < 260) score += 0.05;
  }

  if (maxWeight === 0) return 0;
  return score / maxWeight;
}

export class ActionCacheService {
  constructor(private readonly db: DbContext) {}

  recordAction(params: {
    url: string;
    actionType: "click" | "type" | "select";
    intent: string;
    selector: CachedSelector;
  }): ActionCacheEntry {
    const urlPattern = normalizeUrlPattern(params.url);
    const cacheKey = buildActionCacheKey(
      urlPattern,
      params.actionType,
      params.intent
    );
    const now = new Date().toISOString();

    this.db.db
      .prepare(
        `INSERT INTO action_cache (
          cache_key, url_pattern, action_type, action_intent, selector_json,
          hit_count, fail_count, heal_count, last_verified_at, created_at
        ) VALUES (?, ?, ?, ?, ?, 0, 0, 0, ?, ?)
        ON CONFLICT(cache_key) DO UPDATE SET
          selector_json = excluded.selector_json,
          last_verified_at = excluded.last_verified_at`
      )
      .run(
        cacheKey,
        urlPattern,
        params.actionType,
        params.intent,
        JSON.stringify(params.selector),
        now,
        now
      );

    return {
      cacheKey,
      urlPattern,
      actionType: params.actionType,
      actionIntent: params.intent,
      selector: params.selector,
      hitCount: 0,
      failCount: 0,
      healCount: 0,
      lastVerifiedAt: now,
    };
  }

  private getEntry(cacheKey: string): ActionCacheEntry | null {
    const row = this.db.db
      .query(
        `SELECT cache_key, url_pattern, action_type, action_intent, selector_json,
                hit_count, fail_count, heal_count, last_verified_at, last_healed_at
         FROM action_cache
         WHERE cache_key = ?`
      )
      .get(cacheKey) as {
      cache_key: string;
      url_pattern: string;
      action_type: "click" | "type" | "select";
      action_intent: string;
      selector_json: string;
      hit_count: number;
      fail_count: number;
      heal_count: number;
      last_verified_at: string;
      last_healed_at: string | null;
    } | null;

    if (!row) return null;
    return {
      cacheKey: row.cache_key,
      urlPattern: row.url_pattern,
      actionType: row.action_type,
      actionIntent: row.action_intent,
      selector: JSON.parse(row.selector_json) as CachedSelector,
      hitCount: row.hit_count,
      failCount: row.fail_count,
      healCount: row.heal_count,
      lastVerifiedAt: row.last_verified_at,
      lastHealedAt: row.last_healed_at ?? undefined,
    };
  }

  private async applyLocatorAction(
    session: BrowserSession,
    locator: import("patchright").Locator,
    actionType: "click" | "type" | "select",
    value?: string,
    hub?: WsHub,
    label?: string
  ): Promise<boolean> {
    try {
      await locator.waitFor({ state: "visible", timeout: 1200 });
      const box = await locator.boundingBox().catch(() => null);
      if (box) {
        const cx = Math.round(box.x + box.width / 2);
        const cy = Math.round(box.y + box.height / 2);
        const ts = new Date().toISOString();
        hub?.broadcast({
          type: "agent:cursor",
          timestamp: ts,
          payload: {
            runId: session.runId,
            sessionId: session.sessionId,
            agentId: session.agentId,
            agentName: session.agentName,
            color: session.color,
            x: cx,
            y: cy,
            action: actionType === "type" ? "type" : "click",
            label: label ?? actionType,
            targetRect: {
              x: Math.round(box.x),
              y: Math.round(box.y),
              width: Math.round(box.width),
              height: Math.round(box.height),
            },
            timestamp: ts,
          },
        });
      }

      if (actionType === "click") {
        await locator.click({ timeout: 2000 });
        await waitForSettled(session, 1500);
      } else if (actionType === "type") {
        await locator.fill(value ?? "", { timeout: 2000 });
      } else if (actionType === "select") {
        await locator.selectOption(value ?? "", { timeout: 2000 });
      }
      return true;
    } catch {
      return false;
    }
  }

  async tryExecuteCachedAction(params: {
    session: BrowserSession;
    url: string;
    actionType: "click" | "type" | "select";
    intent: string;
    value?: string;
    hub?: WsHub;
  }): Promise<CachedActionResult> {
    const urlPattern = normalizeUrlPattern(params.url);
    const cacheKey = buildActionCacheKey(
      urlPattern,
      params.actionType,
      params.intent
    );
    const entry = this.getEntry(cacheKey);
    if (!entry) {
      return { hit: false, healed: false };
    }

    const sel = entry.selector;
    const directCandidates: Array<() => import("patchright").Locator> = [];
    if (sel.testId) {
      directCandidates.push(() =>
        params.session.page.locator(`[data-testid="${sel.testId}"]`).first()
      );
    }
    if (sel.id) {
      directCandidates.push(() =>
        params.session.page.locator(`#${sel.id}`).first()
      );
    }
    if (sel.css) {
      directCandidates.push(() =>
        params.session.page.locator(sel.css!).first()
      );
    }
    if (sel.name) {
      directCandidates.push(() =>
        params.session.page.locator(`[name="${sel.name}"]`).first()
      );
    }

    // 1. Direct fast selector replay
    for (const makeLocator of directCandidates) {
      const ok = await this.applyLocatorAction(
        params.session,
        makeLocator(),
        params.actionType,
        params.value,
        params.hub,
        params.intent
      );
      if (ok) {
        this.db.db
          .prepare(
            `UPDATE action_cache
             SET hit_count = hit_count + 1, last_verified_at = ?
             WHERE cache_key = ?`
          )
          .run(new Date().toISOString(), cacheKey);
        return {
          hit: true,
          healed: false,
          zeroToken: true,
          selector: sel,
        };
      }
    }

    // 2. Zero-Token Heuristic Self-Healing
    const liveElements = await extractDomTree(params.session.page).catch(
      () => [] as InteractiveElement[]
    );
    const scored = liveElements
      .map((el) => ({
        el,
        score: scoreHeuristicCandidate(sel, el),
      }))
      .sort((a, b) => b.score - a.score);

    const best = scored[0];
    const second = scored[1];
    const clearMargin = !second || best.score - second.score >= 0.08;

    if (best && best.score >= 0.72 && clearMargin) {
      const healedSelector = elementToCachedSelector(best.el);
      const ok = await this.applyLocatorAction(
        params.session,
        params.session.page.locator(best.el.selectorHint).first(),
        params.actionType,
        params.value,
        params.hub,
        `healed: ${params.intent}`
      );
      if (ok) {
        const now = new Date().toISOString();
        this.db.db
          .prepare(
            `UPDATE action_cache
             SET selector_json = ?, hit_count = hit_count + 1, heal_count = heal_count + 1,
                 last_verified_at = ?, last_healed_at = ?
             WHERE cache_key = ?`
          )
          .run(JSON.stringify(healedSelector), now, now, cacheKey);

        return {
          hit: true,
          healed: true,
          healMethod: "heuristic",
          zeroToken: true,
          healedSelector,
        };
      }
    }

    this.db.db
      .prepare(
        `UPDATE action_cache SET fail_count = fail_count + 1 WHERE cache_key = ?`
      )
      .run(cacheKey);
    return { hit: false, healed: false, stale: true };
  }

  saveFlow(params: {
    projectName: string;
    testCaseCode: string;
    targetUrl: string;
    steps: RecordedFlowStep[];
    assertions: FlowAssertions;
  }): void {
    const flowKey = buildFlowKey(params.projectName, params.testCaseCode);
    const now = new Date().toISOString();
    this.db.db
      .prepare(
        `INSERT INTO flow_cache (
          flow_key, project_key, test_case_code, target_url_pattern,
          steps_json, expected_assertions_json, hit_count, last_verified_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
        ON CONFLICT(flow_key) DO UPDATE SET
          steps_json = excluded.steps_json,
          expected_assertions_json = excluded.expected_assertions_json,
          last_verified_at = excluded.last_verified_at,
          updated_at = excluded.updated_at`
      )
      .run(
        flowKey,
        params.projectName.trim().toLowerCase(),
        params.testCaseCode,
        normalizeUrlPattern(params.targetUrl),
        JSON.stringify(params.steps),
        JSON.stringify(params.assertions),
        now,
        now
      );
  }

  async tryReplayCachedFlow(params: {
    session: BrowserSession;
    config: AuditConfig;
    testCase: TestCaseRecord;
    hub?: WsHub;
  }): Promise<FlowReplayResult> {
    const flowKey = buildFlowKey(
      params.config.projectName,
      params.testCase.code
    );
    const row = this.db.db
      .query(
        `SELECT steps_json, expected_assertions_json
         FROM flow_cache
         WHERE flow_key = ?`
      )
      .get(flowKey) as {
      steps_json: string;
      expected_assertions_json: string;
    } | null;

    if (!row) {
      return {
        replayed: false,
        healedCount: 0,
        stepsExecuted: 0,
        zeroToken: false,
        reason: "cache_miss",
      };
    }

    const steps = JSON.parse(row.steps_json) as RecordedFlowStep[];
    const assertions = JSON.parse(row.expected_assertions_json) as FlowAssertions;
    const netErrStart = params.session.networkErrors.length;
    const consoleErrStart = params.session.consoleErrors.length;

    let healedCount = 0;
    let stepsExecuted = 0;

    for (const step of steps) {
      if (step.kind === "navigate" && step.url) {
        const navRes = await navigate(params.session, step.url, params.hub);
        if (!navRes.ok) {
          return {
            replayed: false,
            healedCount,
            stepsExecuted,
            zeroToken: false,
            reason: `navigate_failed: ${navRes.error}`,
          };
        }
        stepsExecuted += 1;
        continue;
      }

      let value = step.value;
      if (step.kind === "fill_credential" && step.role && step.field) {
        const cred = params.config.credentials.find(
          (c) => c.role.toLowerCase() === step.role!.toLowerCase()
        );
        value = cred?.[step.field];
        if (!value) {
          return {
            replayed: false,
            healedCount,
            stepsExecuted,
            zeroToken: false,
            reason: `missing_credential: ${step.role}.${step.field}`,
          };
        }
      }

      const actionType =
        step.kind === "click"
          ? "click"
          : step.kind === "select"
            ? "select"
            : "type";

      const res = await this.tryExecuteCachedAction({
        session: params.session,
        url: params.session.page.url(),
        actionType,
        intent: step.intent,
        value,
        hub: params.hub,
      });

      if (!res.hit) {
        return {
          replayed: false,
          healedCount,
          stepsExecuted,
          zeroToken: false,
          reason: `step_stale: ${step.intent}`,
        };
      }
      if (res.healed) healedCount += 1;
      stepsExecuted += 1;
    }

    // Bug Safety Gatekeeper: NEVER mask new 500s, console errors, or wrong final URL!
    const newServerErrors = params.session.networkErrors
      .slice(netErrStart)
      .filter((n) => (n.status ?? 0) >= 500);
    const newConsoleErrors = params.session.consoleErrors.slice(consoleErrStart);

    if (!assertions.allowErrors && newServerErrors.length > assertions.maxServerErrors) {
      return {
        replayed: false,
        healedCount,
        stepsExecuted,
        zeroToken: false,
        reason: `regression_http_500 (${newServerErrors.length})`,
      };
    }
    if (!assertions.allowErrors && newConsoleErrors.length > assertions.maxConsoleErrors) {
      return {
        replayed: false,
        healedCount,
        stepsExecuted,
        zeroToken: false,
        reason: `regression_console_error (${newConsoleErrors.length})`,
      };
    }

    const finalPattern = normalizeUrlPattern(params.session.page.url());
    if (
      assertions.expectedFinalUrlPattern &&
      finalPattern !== assertions.expectedFinalUrlPattern
    ) {
      return {
        replayed: false,
        healedCount,
        stepsExecuted,
        zeroToken: false,
        reason: `url_mismatch: got ${finalPattern}, expected ${assertions.expectedFinalUrlPattern}`,
      };
    }

    this.db.db
      .prepare(
        `UPDATE flow_cache SET hit_count = hit_count + 1, last_verified_at = ? WHERE flow_key = ?`
      )
      .run(new Date().toISOString(), flowKey);

    return {
      replayed: true,
      status: "pass",
      healedCount,
      stepsExecuted,
      zeroToken: true,
    };
  }

  getStats(): ActionCacheStats {
    const rows = this.db.db
      .query(
        `SELECT cache_key, url_pattern, action_type, action_intent, selector_json,
                hit_count, fail_count, heal_count, last_verified_at, last_healed_at
         FROM action_cache
         ORDER BY hit_count DESC, last_verified_at DESC
         LIMIT 200`
      )
      .all() as Array<{
      cache_key: string;
      url_pattern: string;
      action_type: "click" | "type" | "select";
      action_intent: string;
      selector_json: string;
      hit_count: number;
      fail_count: number;
      heal_count: number;
      last_verified_at: string;
      last_healed_at: string | null;
    }>;

    const entries: ActionCacheEntry[] = rows.map((r) => ({
      cacheKey: r.cache_key,
      urlPattern: r.url_pattern,
      actionType: r.action_type,
      actionIntent: r.action_intent,
      selector: JSON.parse(r.selector_json) as CachedSelector,
      hitCount: r.hit_count,
      failCount: r.fail_count,
      healCount: r.heal_count,
      lastVerifiedAt: r.last_verified_at,
      lastHealedAt: r.last_healed_at ?? undefined,
    }));

    const flowRow = this.db.db
      .query("SELECT COUNT(*) AS cnt FROM flow_cache")
      .get() as { cnt: number } | null;

    const totalHits = entries.reduce((s, e) => s + e.hitCount, 0);
    const totalHeals = entries.reduce((s, e) => s + e.healCount, 0);

    return {
      totalActions: entries.length,
      totalHits,
      totalHeals,
      cachedFlows: flowRow?.cnt ?? 0,
      estimatedTokensSaved: totalHits * 1200,
      entries,
    };
  }

  clearAll(): void {
    this.db.db.prepare("DELETE FROM action_cache").run();
    this.db.db.prepare("DELETE FROM flow_cache").run();
  }

  deleteEntry(cacheKey: string): boolean {
    const info = this.db.db
      .prepare("DELETE FROM action_cache WHERE cache_key = ?")
      .run(cacheKey);
    return info.changes > 0;
  }
}
