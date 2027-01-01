import type { ExecutionMode } from "@torve-qa/shared";

export interface FuzzFinding {
  endpoint: string;
  method: string;
  caseName: string;
  status: number;
  latencyMs: number;
  severity: "critical" | "high" | "medium" | "low";
  issue: string;
  responsePreview: string;
}

export interface FuzzProbeResult {
  endpoint: string;
  method: string;
  caseName: string;
  status: number;
  latencyMs: number;
  contentType: string;
  flagged: boolean;
  issue?: string;
}

export interface ApiFuzzSummary {
  baseUrl: string;
  executionMode: ExecutionMode;
  totalProbes: number;
  serverErrors: number;
  stackTraceLeaks: number;
  slowResponses: number;
  findings: FuzzFinding[];
  probes: FuzzProbeResult[];
}

const STACK_TRACE_PATTERNS = [
  /at\s+Object\.<anonymous>/i,
  /at\s+\w+\s+\([^)]+:\d+:\d+\)/,
  /SQLITE_ERROR/i,
  /PostgresError/i,
  /Traceback \(most recent call last\)/i,
  /SyntaxError:\s+Unexpected/i,
  /ReferenceError:\s+/i,
  /TypeError:\s+Cannot read/i,
  /ECONNREFUSED/,
];

function detectStackTraceLeak(body: string): string | null {
  for (const re of STACK_TRACE_PATTERNS) {
    const m = body.match(re);
    if (m) return m[0];
  }
  return null;
}

function redactAuthHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    out[k] = /authorization|cookie|token|api[-_]?key/i.test(k) ? "[REDACTED]" : v;
  }
  return out;
}

interface FuzzCase {
  name: string;
  method: string;
  path: string;
  headers: Record<string, string>;
  body?: string;
  destructive?: boolean;
}

export function buildFuzzCasesForEndpoint(
  endpointPath: string,
  method = "POST",
  executionMode: ExecutionMode = "full",
  extraHeaders?: Record<string, string>
): FuzzCase[] {
  const safePath = endpointPath.startsWith("/") ? endpointPath : `/${endpointPath}`;
  const baseHeaders: Record<string, string> = {
    Accept: "application/json",
    ...(extraHeaders ?? {}),
  };
  const cases: FuzzCase[] = [];

  // Auth matrix (safe in all modes)
  cases.push({
    name: "auth_missing_header",
    method: "GET",
    path: safePath,
    headers: { Accept: "application/json" },
  });
  cases.push({
    name: "auth_malformed_bearer",
    method: "GET",
    path: safePath,
    headers: {
      ...baseHeaders,
      Authorization: "Bearer invalid.token.here",
    },
  });

  // Invalid ID probe (safe read-only)
  const idBase = safePath.replace(/\/+$/, "");
  if (!idBase.endsWith("99999")) {
    cases.push({
      name: "invalid_nonexistent_id",
      method: "GET",
      path: `${idBase}/non-existent-id-99999`,
      headers: baseHeaders,
    });
    cases.push({
      name: "invalid_negative_id",
      method: "GET",
      path: `${idBase}/-1`,
      headers: baseHeaders,
    });
  }

  // Negative & malformed payload fuzzing (skipped for mutations in prod_safe)
  const allowMutationFuzz = executionMode !== "prod_safe";
  const upper = method.toUpperCase();
  if (allowMutationFuzz && upper !== "GET" && upper !== "HEAD") {
    cases.push(
      {
        name: "malformed_json_syntax",
        method: upper,
        path: safePath,
        headers: { ...baseHeaders, "Content-Type": "application/json" },
        body: "{bad json",
      },
      {
        name: "empty_json_object",
        method: upper,
        path: safePath,
        headers: { ...baseHeaders, "Content-Type": "application/json" },
        body: "{}",
      },
      {
        name: "wrong_json_types",
        method: upper,
        path: safePath,
        headers: { ...baseHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ id: "not-a-number", name: 12345, items: "not-an-array" }),
      },
      {
        name: "oversized_string_10kb",
        method: upper,
        path: safePath,
        headers: { ...baseHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ input: "A".repeat(10_240) }),
      },
      {
        name: "special_chars_payload",
        method: upper,
        path: safePath,
        headers: { ...baseHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ input: `"'<>\\0\n\r; DROP TABLE test;--` }),
      }
    );
  }

  return cases;
}

export async function runApiFuzzSuite(options: {
  baseUrl: string;
  endpoints: Array<{ path: string; method?: string }>;
  executionMode: ExecutionMode;
  customHeaders?: Record<string, string>;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<ApiFuzzSummary> {
  const origin = options.baseUrl.replace(/\/+$/, "");
  const timeoutMs = options.timeoutMs ?? 8000;

  const findings: FuzzFinding[] = [];
  const probes: FuzzProbeResult[] = [];
  let serverErrors = 0;
  let stackTraceLeaks = 0;
  let slowResponses = 0;

  const allCases: FuzzCase[] = [];
  for (const ep of options.endpoints.slice(0, 12)) {
    allCases.push(
      ...buildFuzzCasesForEndpoint(
        ep.path,
        ep.method ?? "POST",
        options.executionMode,
        options.customHeaders
      )
    );
  }

  for (const fc of allCases) {
    if (options.signal?.aborted) break;

    const url = `${origin}${fc.path}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onAbort = () => controller.abort();
    options.signal?.addEventListener("abort", onAbort, { once: true });

    const start = Date.now();
    try {
      const res = await fetch(url, {
        method: fc.method,
        headers: fc.headers,
        body: fc.body,
        redirect: "manual",
        signal: controller.signal,
      });
      const latencyMs = Date.now() - start;
      const contentType = res.headers.get("content-type") ?? "";
      const bodyText = await res.text().catch(() => "");
      const preview = bodyText.replace(/\s+/g, " ").trim().slice(0, 220);

      let flagged = false;
      let issue: string | undefined;

      if (res.status >= 500) {
        serverErrors += 1;
        flagged = true;
        issue = `Unhandled HTTP ${res.status} server error on ${fc.name}`;
        findings.push({
          endpoint: fc.path,
          method: fc.method,
          caseName: fc.name,
          status: res.status,
          latencyMs,
          severity: "high",
          issue,
          responsePreview: preview,
        });
      }

      const leak = detectStackTraceLeak(bodyText);
      if (leak) {
        stackTraceLeaks += 1;
        flagged = true;
        const leakIssue = `Stack trace / internal error leaked (${leak})`;
        issue = issue ? `${issue}; ${leakIssue}` : leakIssue;
        findings.push({
          endpoint: fc.path,
          method: fc.method,
          caseName: fc.name,
          status: res.status,
          latencyMs,
          severity: "high",
          issue: leakIssue,
          responsePreview: preview,
        });
      }

      if (latencyMs > 5000) {
        slowResponses += 1;
        flagged = true;
        findings.push({
          endpoint: fc.path,
          method: fc.method,
          caseName: fc.name,
          status: res.status,
          latencyMs,
          severity: "medium",
          issue: `Slow response latency (${latencyMs}ms > 5000ms)`,
          responsePreview: preview,
        });
      }

      probes.push({
        endpoint: fc.path,
        method: fc.method,
        caseName: fc.name,
        status: res.status,
        latencyMs,
        contentType,
        flagged,
        issue,
      });
    } catch (err) {
      const latencyMs = Date.now() - start;
      probes.push({
        endpoint: fc.path,
        method: fc.method,
        caseName: fc.name,
        status: 0,
        latencyMs,
        contentType: "",
        flagged: false,
        issue: `Network error (${JSON.stringify(redactAuthHeaders(fc.headers))}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      });
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
    }
  }

  return {
    baseUrl: origin,
    executionMode: options.executionMode,
    totalProbes: probes.length,
    serverErrors,
    stackTraceLeaks,
    slowResponses,
    findings,
    probes,
  };
}
