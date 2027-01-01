import type { AgentType } from "@torve-qa/shared";
import type { SubAgentContext, SubAgentExecutor, SubAgentResult } from "./types";

export class SubAgentRegistry {
  private readonly executors = new Map<AgentType, SubAgentExecutor>();

  register(executor: SubAgentExecutor): void {
    this.executors.set(executor.agentType, executor);
  }

  has(agentType: AgentType): boolean {
    return this.executors.has(agentType);
  }

  listRegistered(): AgentType[] {
    return Array.from(this.executors.keys());
  }

  get(agentType: AgentType): SubAgentExecutor {
    const found = this.executors.get(agentType);
    if (found) return found;

    return {
      agentType,
      async execute(ctx: SubAgentContext): Promise<SubAgentResult> {
        return {
          status: "blocked",
          actual: `Agent type "${ctx.testCase.agent_type}" not yet registered in this build phase.`,
          evidenceIds: [],
          durationMs: 0,
        };
      },
    };
  }
}
