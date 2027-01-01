import type {
  AuditConfig,
  PlannedTestCase,
  ProductionRisk,
} from "@torve-qa/shared";

const LOCAL_HOST_PATTERNS = [
  /^localhost$/i,
  /^127\.0\.0\.1$/,
  /^0\.0\.0\.0$/,
  /^::1$/,
  /^\[::1\]$/,
  /\.local$/i,
  /^192\.168\.\d{1,3}\.\d{1,3}$/,
  /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/,
  /^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/,
];

const NON_PROD_MARKERS = [
  "staging",
  "stage",
  "dev",
  "develop",
  "test",
  "testing",
  "qa",
  "preview",
  "sandbox",
  "canary",
  "preprod",
  "uat",
  "local",
];

function parseHostname(rawUrl: string): string | null {
  try {
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(rawUrl)
      ? rawUrl
      : `https://${rawUrl}`;
    const parsed = new URL(withScheme);
    return parsed.hostname || null;
  } catch {
    return null;
  }
}

function isLocalHost(hostname: string): boolean {
  return LOCAL_HOST_PATTERNS.some((re) => re.test(hostname));
}

function hasNonProdMarker(raw: string): boolean {
  const lower = raw.toLowerCase();
  if (NON_PROD_MARKERS.some((marker) => lower.includes(marker))) {
    return true;
  }
  // Vercel preview URLs typically look like project-git-branch-org.vercel.app
  if (/\.vercel\.app$/i.test(lower) && lower.includes("-git-")) {
    return true;
  }
  return false;
}

export function detectProductionRisk(
  targetUrl?: string,
  dbUrl?: string
): ProductionRisk {
  const reasons: string[] = [];

  if (targetUrl?.trim()) {
    const host = parseHostname(targetUrl.trim());
    if (host && !isLocalHost(host) && !hasNonProdMarker(host)) {
      reasons.push(
        `Target host "${host}" appears to be a live/production domain without staging/dev/preview markers.`
      );
    }
  }

  if (dbUrl?.trim()) {
    const dbHost = parseHostname(dbUrl.trim());
    if (
      dbHost &&
      !isLocalHost(dbHost) &&
      !hasNonProdMarker(dbUrl.trim())
    ) {
      reasons.push(
        `Database host "${dbHost}" appears to be a remote non-staging database.`
      );
    }
  }

  return {
    isLikelyProd: reasons.length > 0,
    reasons,
  };
}

export interface ModeValidationResult {
  allowed: boolean;
  effectiveMode: AuditConfig["executionMode"];
  requiresConfirmation: boolean;
  warnings: string[];
  error?: string;
}

export function validateExecutionMode(
  config: Pick<AuditConfig, "executionMode" | "allowLiveFullTest">,
  prodRisk: ProductionRisk
): ModeValidationResult {
  const warnings: string[] = [];

  if (config.executionMode === "prod_safe") {
    if (prodRisk.isLikelyProd) {
      warnings.push(
        "Prod-Safe mode active: destructive tests will be removed or converted into safe read-only smoke checks."
      );
    }
    return {
      allowed: true,
      effectiveMode: "prod_safe",
      requiresConfirmation: false,
      warnings,
    };
  }

  if (config.executionMode === "override") {
    if (config.allowLiveFullTest !== true) {
      return {
        allowed: false,
        effectiveMode: "override",
        requiresConfirmation: true,
        warnings: prodRisk.reasons,
        error:
          "Override mode requires explicit confirmation (allowLiveFullTest: true) to run unrestricted tests.",
      };
    }
    warnings.push(
      "Unrestricted Override mode confirmed: full destructive & CRUD testing enabled."
    );
    return {
      allowed: true,
      effectiveMode: "override",
      requiresConfirmation: false,
      warnings,
    };
  }

  // executionMode === "full"
  if (prodRisk.isLikelyProd && config.allowLiveFullTest !== true) {
    return {
      allowed: false,
      effectiveMode: "full",
      requiresConfirmation: true,
      warnings: prodRisk.reasons,
      error:
        "Production target detected. Switch to prod_safe mode OR explicitly confirm unrestricted override (allowLiveFullTest: true).",
    };
  }

  return {
    allowed: true,
    effectiveMode: "full",
    requiresConfirmation: false,
    warnings,
  };
}

const DESTRUCTIVE_VERBS = /\b(delete|drop|truncate|purge|destroy|wipe|cancel subscription|charge card)\b/i;

export function applyProdSafeFilter(
  testCases: PlannedTestCase[]
): PlannedTestCase[] {
  return testCases.map((tc) => {
    const looksDestructive =
      tc.requiresDestructive ||
      DESTRUCTIVE_VERBS.test(tc.title) ||
      tc.steps.some((s) => DESTRUCTIVE_VERBS.test(s));

    if (!looksDestructive) return tc;

    return {
      ...tc,
      title: `[SAFE SMOKE] ${tc.title}`,
      requiresDestructive: false,
      steps: [
        "Open target screen or endpoint using read-only/whitelisted test account only.",
        "Verify UI control/route renders and enforces authorization without executing destructive mutation.",
        "Confirm no unintended state change occurred.",
      ],
      expected: `Safe read-only verification passes without deleting/modifying live data. Original goal: ${tc.expected}`,
    };
  });
}
