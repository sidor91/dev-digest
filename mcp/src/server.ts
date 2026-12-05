import { McpServer } from '@modelcontextprotocol/server';
import type {
  AgentDirectory,
  BlastRadiusReader,
  Clock,
  ConventionDirectory,
  PullIdCache,
  PullList,
  RepositoryDirectory,
  ReviewHistory,
} from './application/ports.js';
import type { ReviewRun } from './application/review-run.js';
import type { DeliveryMark } from './application/run-ledger.js';
import { registerGetBlastRadius } from './tools/get-blast-radius.js';
import { registerGetConventions } from './tools/get-conventions.js';
import { registerGetFindings } from './tools/get-findings.js';
import { registerListAgents } from './tools/list-agents.js';
import { registerRunAgentOnPr } from './tools/run-agent-on-pr.js';

// With tool search on, this is the main signal a model gets before any tool loads.
const INSTRUCTIONS =
  "Use DevDigest to review a GitHub pull request with the user's configured reviewer agents, read findings of a finished review, or get a repository's accepted coding conventions. " +
  "Flow: list_agents → run_agent_on_pr → get_findings; after a timeout call get_findings before running again, because each run costs money.";

/**
 * Read ports, process state, settings and the bound run use case. A port that
 * starts a review never belongs here: only that use case reaches it.
 */
export interface ServerDeps {
  readonly agents: AgentDirectory;
  readonly repositories: RepositoryDirectory;
  readonly conventions: ConventionDirectory;
  readonly pulls: PullList;
  readonly history: ReviewHistory;
  readonly blast: BlastRadiusReader;
  readonly pullIds: PullIdCache;
  readonly ledger: DeliveryMark;
  readonly clock: Clock;
  /** How long a call may wait for an active run. */
  readonly waitSeconds: number;
  /** For the one tool that writes. */
  readonly runReview: ReviewRun;
}

/** Registration order is the order clients see in `tools/list`. */
export function createServer(deps: ServerDeps): McpServer {
  const server = new McpServer(
    { name: 'devdigest-mcp', version: '0.1.0' },
    { instructions: INSTRUCTIONS },
  );
  registerListAgents(server, deps.agents);
  registerRunAgentOnPr(server, deps.runReview);
  const { agents, repositories, pulls, history, pullIds, ledger, clock, waitSeconds } = deps;
  registerGetFindings(server, { agents, repositories, pulls, history, pullIds, ledger, clock, waitSeconds });
  registerGetConventions(server, { repositories: deps.repositories, conventions: deps.conventions });
  registerGetBlastRadius(server, { repositories, pulls, pullIds, blast: deps.blast });
  return server;
}
