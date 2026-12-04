import { McpServer } from '@modelcontextprotocol/server';
import type {
  AgentDirectory,
  Clock,
  ConventionDirectory,
  PullIdCache,
  PullList,
  RepositoryDirectory,
  ReviewHistory,
} from './application/ports.js';
import { registerGetBlastRadius } from './tools/get-blast-radius.js';
import { registerGetConventions } from './tools/get-conventions.js';
import { registerGetFindings } from './tools/get-findings.js';
import { registerListAgents } from './tools/list-agents.js';

// With tool search on, this is the main signal a model gets before any tool loads.
const INSTRUCTIONS =
  "Use DevDigest to review a GitHub pull request with the user's configured reviewer agents, read findings of a finished review, or get a repository's accepted coding conventions. " +
  "Flow: list_agents → run_agent_on_pr → get_findings; after a timeout call get_findings before running again, because each run costs money.";

/** Read ports, process state and settings. A port that starts a review never belongs here. */
export interface ServerDeps {
  readonly agents: AgentDirectory;
  readonly repositories: RepositoryDirectory;
  readonly conventions: ConventionDirectory;
  readonly pulls: PullList;
  readonly history: ReviewHistory;
  readonly pullIds: PullIdCache;
  readonly clock: Clock;
  /** How long a call may wait for an active run. */
  readonly waitSeconds: number;
}

/** Registration order is the order clients see in `tools/list`. */
export function createServer(deps: ServerDeps): McpServer {
  const server = new McpServer(
    { name: 'devdigest-mcp', version: '0.1.0' },
    { instructions: INSTRUCTIONS },
  );
  registerListAgents(server, deps.agents);
  const { agents, repositories, pulls, history, pullIds, clock, waitSeconds } = deps;
  registerGetFindings(server, { agents, repositories, pulls, history, pullIds, clock, waitSeconds });
  registerGetConventions(server, { repositories: deps.repositories, conventions: deps.conventions });
  registerGetBlastRadius(server);
  return server;
}
