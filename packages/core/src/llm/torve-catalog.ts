import type {
  ModelPresetsConfig,
  TorveModelInfo,
  TorveModelPricing,
} from "@torve-qa/shared";
import type { DbContext } from "../db/client";

export const MODELS_CACHE_KEY = "torve_models_cache";
export const MODELS_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

export const DEFAULT_FALLBACK_PRICING: TorveModelPricing = {
  promptPer1M: 0.5,
  completionPer1M: 1.5,
};

export const DEFAULT_MODEL_PRESETS: ModelPresetsConfig = {
  eco: {
    orchestrator: {
      primary: "openai/gpt-4.1-mini",
      fallback: "google/gemini-2.5-flash",
    },
    browser_fast: {
      primary: "google/gemini-2.5-flash-lite",
      fallback: "openai/gpt-4.1-nano",
    },
    vision: {
      primary: "google/gemini-2.5-flash",
      fallback: "openai/gpt-4.1-mini",
    },
    api_db: {
      primary: "openai/gpt-4.1-nano",
      fallback: "google/gemini-2.5-flash-lite",
    },
    code_audit: {
      primary: "openai/gpt-4.1-mini",
      fallback: "deepseek/deepseek-chat",
    },
  },
  balanced: {
    orchestrator: {
      primary: "anthropic/claude-sonnet-4",
      fallback: "openai/gpt-4.1",
    },
    browser_fast: {
      primary: "google/gemini-2.5-flash",
      fallback: "openai/gpt-4.1-mini",
    },
    vision: {
      primary: "openai/gpt-4.1",
      fallback: "google/gemini-2.5-flash",
    },
    api_db: {
      primary: "openai/gpt-4.1-mini",
      fallback: "google/gemini-2.5-flash",
    },
    code_audit: {
      primary: "anthropic/claude-sonnet-4",
      fallback: "openai/gpt-4.1",
    },
  },
  deep: {
    orchestrator: {
      primary: "anthropic/claude-opus-4",
      fallback: "openai/o3",
    },
    browser_fast: {
      primary: "openai/gpt-4.1-mini",
      fallback: "google/gemini-2.5-flash",
    },
    vision: {
      primary: "anthropic/claude-sonnet-4",
      fallback: "openai/gpt-4.1",
    },
    api_db: {
      primary: "openai/gpt-4.1",
      fallback: "anthropic/claude-sonnet-4",
    },
    code_audit: {
      primary: "anthropic/claude-opus-4",
      fallback: "openai/gpt-4.1",
    },
  },
  maxBudgetUsd: 5.0,
};

export interface ModelSearchFilters {
  visionOnly?: boolean;
  dealsOnly?: boolean;
}

interface CachedCatalogPayload {
  fetchedAt: string;
  models: TorveModelInfo[];
}

export function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "");
}

function toFiniteNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function normalizePricing(raw: Record<string, unknown>): TorveModelPricing {
  const pricingObj =
    raw.pricing && typeof raw.pricing === "object"
      ? (raw.pricing as Record<string, unknown>)
      : raw;

  const rawPrompt =
    toFiniteNumber(pricingObj.promptPer1M) ??
    toFiniteNumber(pricingObj.prompt_per_1m) ??
    toFiniteNumber(pricingObj.inputPer1M) ??
    toFiniteNumber(pricingObj.prompt) ??
    toFiniteNumber(pricingObj.input);

  const rawCompletion =
    toFiniteNumber(pricingObj.completionPer1M) ??
    toFiniteNumber(pricingObj.completion_per_1m) ??
    toFiniteNumber(pricingObj.outputPer1M) ??
    toFiniteNumber(pricingObj.completion) ??
    toFiniteNumber(pricingObj.output);

  if (rawPrompt === undefined && rawCompletion === undefined) {
    return DEFAULT_FALLBACK_PRICING;
  }

  const p = rawPrompt ?? DEFAULT_FALLBACK_PRICING.promptPer1M;
  const c = rawCompletion ?? DEFAULT_FALLBACK_PRICING.completionPer1M;

  // Heuristic: per-token prices are tiny (< 0.01 USD per token => scale by 1,000,000)
  const isPerToken =
    (pricingObj.prompt !== undefined ||
      pricingObj.completion !== undefined ||
      pricingObj.input !== undefined ||
      pricingObj.output !== undefined) &&
    pricingObj.promptPer1M === undefined &&
    pricingObj.prompt_per_1m === undefined &&
    Math.max(p, c) < 0.01;

  return {
    promptPer1M: Number((isPerToken ? p * 1_000_000 : p).toFixed(6)),
    completionPer1M: Number((isPerToken ? c * 1_000_000 : c).toFixed(6)),
  };
}

function normalizeRawModel(rawItem: unknown): TorveModelInfo | null {
  if (!rawItem || typeof rawItem !== "object") return null;
  const raw = rawItem as Record<string, unknown>;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  if (!id) return null;

  const name =
    typeof raw.name === "string" && raw.name.trim()
      ? raw.name.trim()
      : id;

  const provider =
    typeof raw.provider === "string" && raw.provider.trim()
      ? raw.provider.trim()
      : typeof raw.owned_by === "string" && raw.owned_by.trim()
        ? raw.owned_by.trim()
        : id.includes("/")
          ? id.split("/")[0]
          : undefined;

  const contextLength =
    toFiniteNumber(raw.contextLength) ??
    toFiniteNumber(raw.context_length) ??
    toFiniteNumber(raw.max_context_tokens);

  const arch =
    raw.architecture && typeof raw.architecture === "object"
      ? (raw.architecture as Record<string, unknown>)
      : undefined;
  const modality =
    typeof arch?.modality === "string" ? arch.modality.toLowerCase() : "";
  const inputModalities = Array.isArray(arch?.input_modalities)
    ? arch.input_modalities.map(String)
    : [];

  const supportsVision =
    typeof raw.supportsVision === "boolean"
      ? raw.supportsVision
      : typeof raw.supports_vision === "boolean"
        ? raw.supports_vision
        : modality.includes("image") ||
          inputModalities.includes("image") ||
          /vision|gpt-4o|gpt-4\.1|gemini|claude-3|claude-4|claude-sonnet|claude-opus/i.test(
            id
          );

  const supportsTools =
    typeof raw.supportsTools === "boolean"
      ? raw.supportsTools
      : typeof raw.supports_tools === "boolean"
        ? raw.supports_tools
        : Array.isArray(raw.supported_parameters)
          ? raw.supported_parameters.includes("tools")
          : true;

  const isDeal =
    Boolean(raw.isDeal) ||
    Boolean(raw.is_deal) ||
    id.toLowerCase().startsWith("deal/");

  return {
    id,
    name,
    provider,
    contextLength: contextLength && contextLength > 0 ? Math.round(contextLength) : undefined,
    pricing: normalizePricing(raw),
    supportsVision,
    supportsTools,
    isDeal,
  };
}

function getFallbackSeedModels(): TorveModelInfo[] {
  const ids = new Set<string>();
  for (const preset of Object.values({
    eco: DEFAULT_MODEL_PRESETS.eco,
    balanced: DEFAULT_MODEL_PRESETS.balanced,
    deep: DEFAULT_MODEL_PRESETS.deep,
  })) {
    for (const mapping of Object.values(preset)) {
      ids.add(mapping.primary);
      ids.add(mapping.fallback);
    }
  }
  return Array.from(ids).map((id) => ({
    id,
    name: id,
    provider: id.includes("/") ? id.split("/")[0] : undefined,
    contextLength: 128_000,
    pricing: DEFAULT_FALLBACK_PRICING,
    supportsVision: /gemini|gpt-4\.1|claude/i.test(id),
    supportsTools: true,
    isDeal: false,
  }));
}

export class TorveCatalog {
  private memoryModels: TorveModelInfo[] = [];
  private memoryFetchedAt = 0;

  constructor(private readonly db: DbContext) {
    this.loadFromSqlite();
  }

  private loadFromSqlite(): void {
    const raw = this.db.getSettings()[MODELS_CACHE_KEY];
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as CachedCatalogPayload;
      if (Array.isArray(parsed.models)) {
        this.memoryModels = parsed.models;
        this.memoryFetchedAt = parsed.fetchedAt
          ? Date.parse(parsed.fetchedAt) || 0
          : 0;
      }
    } catch {
      // Ignore malformed cache entry
    }
  }

  private saveToSqlite(models: TorveModelInfo[]): void {
    const fetchedAt = new Date().toISOString();
    const payload: CachedCatalogPayload = { fetchedAt, models };
    this.db.setSettings({ [MODELS_CACHE_KEY]: JSON.stringify(payload) });
    this.memoryModels = models;
    this.memoryFetchedAt = Date.parse(fetchedAt);
  }

  isCacheFresh(): boolean {
    if (this.memoryModels.length === 0) return false;
    return Date.now() - this.memoryFetchedAt < MODELS_CACHE_TTL_MS;
  }

  getCachedModels(): TorveModelInfo[] {
    if (this.memoryModels.length > 0) {
      return this.memoryModels;
    }
    return getFallbackSeedModels();
  }

  getModelById(modelId: string): TorveModelInfo | undefined {
    return this.getCachedModels().find((m) => m.id === modelId);
  }

  getPricing(modelId: string): TorveModelPricing {
    return this.getModelById(modelId)?.pricing ?? DEFAULT_FALLBACK_PRICING;
  }

  getContextLength(modelId: string): number {
    return this.getModelById(modelId)?.contextLength ?? 128_000;
  }

  async fetchLiveModels(
    baseUrl: string,
    apiKey?: string
  ): Promise<TorveModelInfo[]> {
    const normalized = normalizeBaseUrl(baseUrl);
    const headers: Record<string, string> = { Accept: "application/json" };
    if (apiKey?.trim()) {
      headers.Authorization = `Bearer ${apiKey.trim()}`;
    }

    const res = await fetch(`${normalized}/models`, {
      method: "GET",
      headers,
    });

    if (!res.ok) {
      throw new Error(`Failed to fetch models from Torve API: HTTP ${res.status}`);
    }

    const body = (await res.json()) as {
      data?: unknown[];
      models?: unknown[];
    };
    const rawList = Array.isArray(body.data)
      ? body.data
      : Array.isArray(body.models)
        ? body.models
        : [];

    const models = rawList
      .map(normalizeRawModel)
      .filter((m): m is TorveModelInfo => m !== null);

    if (models.length > 0) {
      this.saveToSqlite(models);
    }

    return models;
  }

  async getModels(options?: {
    refresh?: boolean;
    baseUrl?: string;
    apiKey?: string;
  }): Promise<{ models: TorveModelInfo[]; source: "live" | "cache" | "seed"; fetchedAt: string | null }> {
    const refresh = Boolean(options?.refresh);
    const settings = this.db.getSettings();
    const baseUrl =
      options?.baseUrl ||
      settings.torve_api_base_url ||
      "https://api.torveai.com/v1";
    const apiKey = options?.apiKey ?? settings.torve_api_key ?? "";

    if (!refresh && this.isCacheFresh()) {
      return {
        models: this.memoryModels,
        source: "cache",
        fetchedAt: this.memoryFetchedAt
          ? new Date(this.memoryFetchedAt).toISOString()
          : null,
      };
    }

    try {
      const live = await this.fetchLiveModels(baseUrl, apiKey);
      if (live.length > 0) {
        return {
          models: live,
          source: "live",
          fetchedAt: new Date(this.memoryFetchedAt).toISOString(),
        };
      }
    } catch {
      // Fall through to cache / seed so the app remains usable offline
    }

    if (this.memoryModels.length > 0) {
      return {
        models: this.memoryModels,
        source: "cache",
        fetchedAt: this.memoryFetchedAt
          ? new Date(this.memoryFetchedAt).toISOString()
          : null,
      };
    }

    return {
      models: getFallbackSeedModels(),
      source: "seed",
      fetchedAt: null,
    };
  }

  searchModels(
    query: string,
    filters?: ModelSearchFilters,
    sourceList?: TorveModelInfo[]
  ): TorveModelInfo[] {
    const q = query.trim().toLowerCase();
    const list = sourceList ?? this.getCachedModels();

    return list.filter((model) => {
      if (filters?.visionOnly && !model.supportsVision) return false;
      if (filters?.dealsOnly && !model.isDeal) return false;
      if (!q) return true;
      return (
        model.id.toLowerCase().includes(q) ||
        model.name.toLowerCase().includes(q) ||
        (model.provider?.toLowerCase().includes(q) ?? false)
      );
    });
  }
}
