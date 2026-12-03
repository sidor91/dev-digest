import type { McpServer } from '@modelcontextprotocol/server';
import type { AgentDirectory, AgentRecord } from '../application/ports.js';
import { failureResult, successResult } from './result.js';

const COST_NOTE = 'avg_cost_usd: average of priced runs in 7 days; null means unknown.';
const NO_ENABLED_AGENT = 'Create or enable an agent in DevDigest Studio, then call list_agents again.';

export function registerListAgents(server: McpServer, agents: AgentDirectory): void {
  server.registerTool(
    'list_agents',
    {
      description:
        'List reviewer agents configured in DevDigest. Call first to get the `agent` id for run_agent_on_pr.',
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (ctx) => {
      try {
        return successResult(toPayload(await agents.listAgents(ctx.mcpReq.signal)));
      } catch (error) {
        return failureResult(error, ctx.mcpReq.signal);
      }
    },
  );
}

function toPayload(agents: readonly AgentRecord[]): Record<string, unknown> {
  return {
    agents: [...agents].sort(compareAgents).map((agent) => ({
      id: agent.id,
      name: agent.name,
      description: agent.description,
      model: agent.model,
      enabled: agent.enabled,
      avg_cost_usd: agent.avgCostUsd === null ? null : Number(agent.avgCostUsd.toFixed(6)),
    })),
    total: agents.length,
    omitted: 0,
    cost_note: COST_NOTE,
    ...(agents.some((agent) => agent.enabled) ? {} : { next: NO_ENABLED_AGENT }),
  };
}

function compareAgents(a: AgentRecord, b: AgentRecord): number {
  return (
    Number(b.enabled) - Number(a.enabled) ||
    compareCodePoints(a.name, b.name) ||
    compareCodePoints(a.id, b.id)
  );
}

/** UTF-8 byte order is code point order. String `<` compares UTF-16 units instead. */
function compareCodePoints(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a), Buffer.from(b));
}
