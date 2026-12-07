import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import type { AgentDirectory, AgentRecord } from '../application/ports.js';
import { compareCodePoints, failureResult, listResult, nextField, REST_IN_STUDIO, safeText } from './result.js';

const MAX_AGENTS = 50;
const MAX_DESCRIPTION = 200;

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
        return agentsResult(await agents.listAgents(ctx.mcpReq.signal));
      } catch (error) {
        return failureResult(error, ctx.mcpReq.signal);
      }
    },
  );
}

function agentsResult(agents: readonly AgentRecord[]): CallToolResult {
  const noneEnabled = !agents.some((agent) => agent.enabled);
  return listResult([...agents].sort(compareAgents), MAX_AGENTS, agentItem, (shown, omitted) => ({
    agents: shown,
    total: agents.length,
    omitted,
    cost_note: COST_NOTE,
    ...nextField(noneEnabled && NO_ENABLED_AGENT, omitted > 0 && REST_IN_STUDIO),
  }));
}

function agentItem(agent: AgentRecord): Record<string, unknown> {
  return {
    id: safeText(agent.id),
    name: safeText(agent.name),
    description: safeText(agent.description, MAX_DESCRIPTION),
    model: safeText(agent.model),
    enabled: agent.enabled,
    avg_cost_usd: agent.avgCostUsd === null ? null : Number(agent.avgCostUsd.toFixed(6)),
  };
}

function compareAgents(a: AgentRecord, b: AgentRecord): number {
  return (
    Number(b.enabled) - Number(a.enabled) ||
    compareCodePoints(a.name, b.name) ||
    compareCodePoints(a.id, b.id)
  );
}
