import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod";
import type { McpServerConfig } from "@torve-qa/shared";
import type { DbContext } from "../db/client";
import type { AgentTool } from "../llm/agent-loop";

export const MCP_SERVERS_KEY = "mcp_servers_config";

export interface McpToolSummary {
  name: string;
  description: string;
}

export interface McpTestResult {
  ok: boolean;
  serverId: string;
  tools: McpToolSummary[];
  latencyMs: number;
  error?: string;
}

function createTransport(config: McpServerConfig) {
  if (config.transport === "stdio") {
    if (!config.command?.trim()) {
      throw new Error(`MCP server "${config.name}" requires a command for stdio transport.`);
    }
    return new StdioClientTransport({
      command: config.command.trim(),
      args: config.args ?? [],
      env: config.env,
    });
  }

  if (!config.url?.trim()) {
    throw new Error(`MCP server "${config.name}" requires a URL for http transport.`);
  }
  return new StreamableHTTPClientTransport(new URL(config.url.trim()), {
    requestInit: config.headers ? { headers: config.headers } : undefined,
  });
}

export class McpHostManager {
  constructor(private readonly db: DbContext) {}

  listConfigs(): McpServerConfig[] {
    const raw = this.db.getSettings()[MCP_SERVERS_KEY];
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as McpServerConfig[]) : [];
    } catch {
      return [];
    }
  }

  saveConfigs(configs: McpServerConfig[]): McpServerConfig[] {
    this.db.setSettings({
      [MCP_SERVERS_KEY]: JSON.stringify(configs),
    });
    return configs;
  }

  async testConnection(config: McpServerConfig): Promise<McpTestResult> {
    const start = Date.now();
    const client = new Client({ name: "torve-qa-host", version: "0.1.0" });
    try {
      const transport = createTransport(config);
      await client.connect(transport);
      const res = await client.listTools();
      const tools: McpToolSummary[] = (res.tools ?? []).map((t) => ({
        name: t.name,
        description: t.description ?? "",
      }));
      return {
        ok: true,
        serverId: config.id,
        tools,
        latencyMs: Date.now() - start,
      };
    } catch (err) {
      return {
        ok: false,
        serverId: config.id,
        tools: [],
        latencyMs: Date.now() - start,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      await client.close().catch(() => {});
    }
  }

  async getToolsForAgent(
    enabledServerIds?: string[]
  ): Promise<{ tools: AgentTool<any>[]; close: () => Promise<void> }> {
    const configs = this.listConfigs().filter(
      (c) =>
        c.enabled &&
        (!enabledServerIds || enabledServerIds.includes(c.id))
    );

    const clients: Client[] = [];
    const tools: AgentTool<any>[] = [];

    for (const cfg of configs) {
      const client = new Client({ name: "torve-qa-agent", version: "0.1.0" });
      try {
        const transport = createTransport(cfg);
        await client.connect(transport);
        const listed = await client.listTools();
        clients.push(client);

        for (const t of listed.tools ?? []) {
          tools.push({
            name: `mcp_${cfg.id}_${t.name}`.replace(/[^a-zA-Z0-9_]/g, "_"),
            description: `[MCP:${cfg.name}] ${t.description ?? t.name}`,
            parameters: z.record(z.string(), z.unknown()),
            execute: async (args: Record<string, unknown>) => {
              return client.callTool({ name: t.name, arguments: args });
            },
          });
        }
      } catch {
        await client.close().catch(() => {});
      }
    }

    return {
      tools,
      close: async () => {
        await Promise.all(clients.map((c) => c.close().catch(() => {})));
      },
    };
  }
}
