import type {
  ModelPreset,
  ModelPresetsConfig,
  ModelRole,
  RoleModelMapping,
  UsageMetrics,
} from "@torve-qa/shared";
import type { DbContext } from "../db/client";
import type { WsHub } from "../ws/hub";
import { DEFAULT_MODEL_PRESETS, TorveCatalog } from "./torve-catalog";
import type { LLMRequest, LLMResponse, LLMTransport } from "./transport";

export const MODEL_PRESETS_KEY = "torve_model_presets";

export class BudgetExceededError extends Error {
  readonly runId: string;
  readonly currentCostUsd: number;
  readonly maxBudgetUsd: number;

  constructor(runId: string, currentCostUsd: number, maxBudgetUsd: number) {
    super(
      `Budget exceeded for run ${runId}: $${currentCostUsd.toFixed(4)} >= cap $${maxBudgetUsd.toFixed(4)}`
    );
    this.name = "BudgetExceededError";
    this.runId = runId;
    this.currentCostUsd = currentCostUsd;
    this.maxBudgetUsd = maxBudgetUsd;
  }
}

export interface RunCostState {
  totalCostUsd: number;
  totalTokens: number;
  byRole: Partial<Record<ModelRole, number>>;
}

export interface RouterGenerateOptions {
  runId: string;
  role: ModelRole;
  preset: ModelPreset;
  overrideModelId?: string;
  request: Omit<LLMRequest, "modelId">;
}

export interface RouterGenerateResult extends LLMResponse {
  usageMetrics: UsageMetrics;
  usedFallback: boolean;
}

export interface TorveModelRouterOptions {
  db: DbContext;
  catalog: TorveCatalog;
  transport: LLMTransport;
  hub?: WsHub;
}

export function computeCostUsd(
  promptTokens: number,
  completionTokens: number,
  pricing: { promptPer1M: number; completionPer1M: number }
): number {
  const promptCost = (promptTokens / 1_000_000) * pricing.promptPer1M;
  const completionCost = (completionTokens / 1_000_000) * pricing.completionPer1M;
  return Number((promptCost + completionCost).toFixed(8));
}

export class TorveModelRouter {
  private readonly runTotals = new Map<string, RunCostState>();

  constructor(private readonly options: TorveModelRouterOptions) {}

  getPresets(): ModelPresetsConfig {
    const raw = this.options.db.getSettings()[MODEL_PRESETS_KEY];
    if (!raw) return DEFAULT_MODEL_PRESETS;
    try {
      const parsed = JSON.parse(raw) as ModelPresetsConfig;
      if (parsed.eco && parsed.balanced && parsed.deep) {
        return parsed;
      }
    } catch {
      // Fallback to defaults if corrupted
    }
    return DEFAULT_MODEL_PRESETS;
  }

  resolveModelMapping(
    role: ModelRole,
    preset: ModelPreset,
    overrideModelId?: string
  ): RoleModelMapping {
    const presets = this.getPresets();
    const mapped = presets[preset]?.[role] ?? DEFAULT_MODEL_PRESETS[preset][role];
    if (overrideModelId?.trim()) {
      return {
        primary: overrideModelId.trim(),
        fallback: mapped.fallback,
      };
    }
    return mapped;
  }

  getRunCostState(runId: string): RunCostState {
    let state = this.runTotals.get(runId);
    if (!state) {
      state = { totalCostUsd: 0, totalTokens: 0, byRole: {} };
      this.runTotals.set(runId, state);
    }
    return state;
  }

  private assertWithinBudget(runId: string): void {
    const maxBudgetUsd = this.getPresets().maxBudgetUsd;
    if (maxBudgetUsd === undefined || maxBudgetUsd <= 0) return;

    const current = this.getRunCostState(runId).totalCostUsd;
    if (current >= maxBudgetUsd) {
      throw new BudgetExceededError(runId, current, maxBudgetUsd);
    }
  }

  private recordUsage(
    runId: string,
    role: ModelRole,
    modelId: string,
    response: LLMResponse
  ): UsageMetrics {
    const pricing = this.options.catalog.getPricing(modelId);
    const costUsd = computeCostUsd(
      response.usage.promptTokens,
      response.usage.completionTokens,
      pricing
    );

    const state = this.getRunCostState(runId);
    state.totalCostUsd = Number((state.totalCostUsd + costUsd).toFixed(8));
    state.totalTokens += response.usage.totalTokens;
    state.byRole[role] = Number(((state.byRole[role] ?? 0) + costUsd).toFixed(8));

    // Persist total_cost_usd on runs table (no-op if run row doesn't exist yet)
    try {
      this.options.db.db
        .prepare("UPDATE runs SET total_cost_usd = ? WHERE id = ?")
        .run(state.totalCostUsd, runId);
    } catch {
      // Ignore if test DB or run row is absent
    }

    this.options.hub?.broadcast({
      type: "cost:updated",
      timestamp: new Date().toISOString(),
      payload: {
        runId,
        totalCostUsd: state.totalCostUsd,
        deltaCostUsd: costUsd,
        totalTokens: state.totalTokens,
        byRole: { ...state.byRole },
      },
    });

    return {
      promptTokens: response.usage.promptTokens,
      completionTokens: response.usage.completionTokens,
      cachedTokens: response.usage.cachedTokens,
      totalTokens: response.usage.totalTokens,
      costUsd,
      modelId,
      role,
      latencyMs: response.latencyMs,
    };
  }

  async generate(opts: RouterGenerateOptions): Promise<RouterGenerateResult> {
    this.assertWithinBudget(opts.runId);

    const mapping = this.resolveModelMapping(
      opts.role,
      opts.preset,
      opts.overrideModelId
    );

    try {
      const response = await this.options.transport.generate({
        ...opts.request,
        modelId: mapping.primary,
      });
      const usageMetrics = this.recordUsage(
        opts.runId,
        opts.role,
        mapping.primary,
        response
      );
      return { ...response, usageMetrics, usedFallback: false };
    } catch (primaryErr) {
      if (
        opts.request.signal?.aborted ||
        mapping.fallback === mapping.primary
      ) {
        throw primaryErr;
      }

      const response = await this.options.transport.generate({
        ...opts.request,
        modelId: mapping.fallback,
      });
      const usageMetrics = this.recordUsage(
        opts.runId,
        opts.role,
        mapping.fallback,
        response
      );
      return { ...response, usageMetrics, usedFallback: true };
    }
  }
}
