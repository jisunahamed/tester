import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import type { DiscoveryResult, TargetType } from "@torve-qa/shared";
import type { DbContext } from "../db/client";
import { detectProductionRisk } from "../planner/mode-policy";
import { parsePrdInputs } from "./prd-parser";
import { scanRepository } from "./repo-scanner";
import { probeUrl } from "./url-prober";

export interface DiscoverOptions {
  repoPath?: string;
  targetUrl?: string;
  dbUrl?: string;
  prdText?: string;
  prdFilePath?: string;
  targetType?: TargetType;
  skipCache?: boolean;
  db?: DbContext;
}

export async function runDiscovery(
  options: DiscoverOptions
): Promise<DiscoveryResult> {
  const repoPath = options.repoPath?.trim();
  const targetUrl = options.targetUrl?.trim();
  const hasRepo = Boolean(repoPath && existsSync(repoPath));

  const [probeOut, requirements] = await Promise.all([
    probeUrl(targetUrl),
    Promise.resolve(parsePrdInputs(options.prdText, options.prdFilePath)),
  ]);

  const prodRisk = detectProductionRisk(targetUrl, options.dbUrl);
  const repoScan = hasRepo ? scanRepository(repoPath!) : null;

  const combinedHash = createHash("sha256")
    .update(repoScan?.fingerprintHash ?? "no-repo")
    .update(`|url:${targetUrl ?? ""}`)
    .update(`|req:${requirements.length}`)
    .digest("hex")
    .slice(0, 24);

  // Check SQLite discovery cache when repo exists and cache isn't skipped
  if (options.db && hasRepo && !options.skipCache) {
    try {
      const cachedRow = options.db.db
        .query(
          "SELECT result_json FROM discovery_cache WHERE fingerprint_hash = ?"
        )
        .get(combinedHash) as { result_json: string } | null;
      if (cachedRow?.result_json) {
        const parsed = JSON.parse(cachedRow.result_json) as DiscoveryResult;
        return {
          ...parsed,
          cached: true,
          prodRisk,
          requirements,
          urlProbe: probeOut?.probe ?? parsed.urlProbe,
        };
      }
    } catch {
      // Cache miss fallback
    }
  }

  const stacks = repoScan?.stacks ?? [];
  const routes = repoScan?.routes ?? [];
  const apiEndpoints = [
    ...(repoScan?.apiEndpoints ?? []),
    ...(probeOut?.openapiEndpoints ?? []),
  ];
  const dbTables = repoScan?.dbTables ?? [];
  const detectedTargetType: TargetType =
    options.targetType ?? repoScan?.detectedTargetType ?? "web";

  const summaryParts: string[] = [];
  if (stacks.length > 0) summaryParts.push(`Stacks: ${stacks.join(", ")}`);
  summaryParts.push(`${routes.length} UI route(s)`);
  summaryParts.push(`${apiEndpoints.length} API endpoint(s)`);
  if (dbTables.length > 0) {
    const rlsCount = dbTables.filter((t) => t.hasRlsHint).length;
    summaryParts.push(`${dbTables.length} DB table(s) (${rlsCount} with RLS)`);
  }
  if (requirements.length > 0) {
    summaryParts.push(`${requirements.length} requirement(s)`);
  }
  if (probeOut?.probe) {
    summaryParts.push(
      probeOut.probe.reachable
        ? `URL HTTP ${probeOut.probe.status}`
        : `URL unreachable`
    );
  }

  const result: DiscoveryResult = {
    fingerprintHash: combinedHash,
    cached: false,
    stacks,
    detectedTargetType,
    routes,
    apiEndpoints,
    dbTables,
    requirements,
    urlProbe: probeOut?.probe,
    prodRisk,
    summary: summaryParts.join(" · "),
  };

  if (options.db) {
    try {
      options.db.db
        .prepare(
          `INSERT INTO discovery_cache (fingerprint_hash, repo_path, target_url, result_json, created_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(fingerprint_hash) DO UPDATE SET
             result_json = excluded.result_json,
             created_at = excluded.created_at`
        )
        .run(
          combinedHash,
          repoPath ?? null,
          targetUrl ?? null,
          JSON.stringify(result),
          new Date().toISOString()
        );
    } catch {
      // Ignore cache write errors
    }
  }

  return result;
}
