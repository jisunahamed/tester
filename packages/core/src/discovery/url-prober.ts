import type { DiscoveredRoute, UrlProbeResult } from "@torve-qa/shared";

const PROBE_TIMEOUT_MS = 10_000;

export interface FullUrlProbeOutput {
  probe: UrlProbeResult;
  openapiEndpoints: DiscoveredRoute[];
}

function extractTitle(html: string): string | undefined {
  const match = html.match(/<title[^>]*>([^<]*)<\/title>/i);
  const title = match?.[1]?.replace(/\s+/g, " ").trim();
  return title || undefined;
}

function hasAuthRedirect(finalUrl: string | undefined, status: number): boolean {
  if (!finalUrl) return status === 401 || status === 403;
  return (
    /\/(login|signin|sign-in|auth|sso)(\/|\?|$)/i.test(finalUrl) ||
    status === 401 ||
    status === 403
  );
}

async function probeOpenApi(
  origin: string
): Promise<DiscoveredRoute[]> {
  const candidates = ["/openapi.json", "/swagger.json"];
  const endpoints: DiscoveredRoute[] = [];

  for (const path of candidates) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    try {
      const res = await fetch(`${origin}${path}`, {
        method: "GET",
        signal: controller.signal,
        headers: { Accept: "application/json" },
      });
      if (!res.ok) continue;
      const body = (await res.json()) as {
        paths?: Record<string, Record<string, unknown>>;
      };
      if (body && typeof body.paths === "object" && body.paths !== null) {
        for (const [routePath, methodsObj] of Object.entries(body.paths)) {
          if (methodsObj && typeof methodsObj === "object") {
            for (const method of Object.keys(methodsObj)) {
              if (
                /^(get|post|put|patch|delete|options|head)$/i.test(method)
              ) {
                endpoints.push({
                  path: routePath,
                  method: method.toUpperCase(),
                  source: "openapi",
                  filePath: path,
                });
              }
            }
          }
        }
        if (endpoints.length > 0) break;
      }
    } catch {
      // Optional probe, ignore failures
    } finally {
      clearTimeout(timer);
    }
  }

  return endpoints.slice(0, 120);
}

export async function probeUrl(targetUrl?: string): Promise<FullUrlProbeOutput | null> {
  if (!targetUrl?.trim()) return null;

  const normalized = /^[a-z][a-z0-9+.-]*:\/\//i.test(targetUrl.trim())
    ? targetUrl.trim()
    : `https://${targetUrl.trim()}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);

  try {
    const res = await fetch(normalized, {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
      headers: {
        "User-Agent": "TorveQA-Discovery/0.1",
        Accept: "text/html,application/json;q=0.9,*/*;q=0.8",
      },
    });

    const contentType = res.headers.get("content-type") ?? "";
    let title: string | undefined;
    if (contentType.includes("text/html")) {
      const text = await res.text();
      title = extractTitle(text.slice(0, 64_000));
    }

    const serverHeader =
      res.headers.get("server") ??
      res.headers.get("x-powered-by") ??
      undefined;
    const finalUrl = res.url || normalized;

    let origin = "";
    try {
      origin = new URL(finalUrl).origin;
    } catch {
      origin = "";
    }

    const openapiEndpoints = origin ? await probeOpenApi(origin) : [];

    return {
      probe: {
        reachable: true,
        status: res.status,
        title,
        finalUrl,
        serverHeader,
        authRedirectHint: hasAuthRedirect(finalUrl, res.status),
      },
      openapiEndpoints,
    };
  } catch (err) {
    return {
      probe: {
        reachable: false,
        error: err instanceof Error ? err.message : String(err),
      },
      openapiEndpoints: [],
    };
  } finally {
    clearTimeout(timer);
  }
}
