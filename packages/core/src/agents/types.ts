import type {
  AgentType,
  AuditConfig,
  Severity,
  TestCaseRecord,
  TestCaseStatus,
} from "@torve-qa/shared";
import type { HybridBrowserPool } from "../browser/pool";
import type { DbContext } from "../db/client";
import type { EvidenceStore } from "../evidence/store";
import type { TorveModelRouter } from "../llm/router";
import type { RunController } from "../runner/run-controller";
import type { WsHub } from "../ws/hub";

export interface SubAgentContext {
  runId: string;
  config: AuditConfig;
  testCase: TestCaseRecord;
  router: TorveModelRouter;
  browserPool: HybridBrowserPool;
  evidenceStore: EvidenceStore;
  hub: WsHub;
  db: DbContext;
  runController: RunController;
  signal: AbortSignal;
  agentId: string;
  agentName: string;
  color: string;
}

export interface SubAgentResult {
  status: TestCaseStatus; // 'pass' | 'partial' | 'fail' | 'blocked'
  actual: string;
  severity?: Severity;
  reproSteps?: string[];
  evidenceIds: string[];
  rootCauseHint?: string;
  durationMs: number;
}

export interface SubAgentExecutor {
  agentType: AgentType;
  execute(ctx: SubAgentContext): Promise<SubAgentResult>;
}

export function safeParseJsonArray(raw?: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}
