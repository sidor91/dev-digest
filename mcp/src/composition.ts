import type { McpServer } from '@modelcontextprotocol/server';
import { DevDigestApi } from './api/client.js';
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
import { type ReviewRun, type ReviewRunPorts, runAgentOnPull } from './application/review-run.js';
import { createRunLedger, type DeliveryMark } from './application/run-ledger.js';
import { type Config, DEFAULT_WAIT_SECONDS } from './config.js';
import { createServer } from './server.js';

const clock: Clock = {
  // Monotonic, so a change of the system time cannot move a deadline.
  now: () => performance.now(),
  sleep: (ms, signal) =>
    new Promise((resolve, reject) => {
      if (signal.aborted) return reject(signal.reason);
      const onAbort = (): void => {
        clearTimeout(timer);
        reject(signal.reason);
      };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal.addEventListener('abort', onAbort, { once: true });
    }),
};

/**
 * Creates long-lived state once and returns a factory that only builds servers.
 * The stdio transport can call the factory more than once per connection, so
 * anything that must survive between calls is created outside it.
 */
export function createServerFactory(
  config: Pick<Config, 'apiUrl'> & Partial<Pick<Config, 'waitSeconds'>>,
): () => McpServer {
  const api = new DevDigestApi(config.apiUrl);
  // A tool gets functions only, so it cannot reach the write through its port.
  const agents: AgentDirectory = { listAgents: (signal) => api.listAgents(signal) };
  const repositories: RepositoryDirectory = { listRepos: (signal) => api.listRepos(signal) };
  const conventions: ConventionDirectory = {
    listConventions: (repoId, signal) => api.listConventions(repoId, signal),
  };
  const pulls: PullList = { listPulls: (repoId, signal) => api.listPulls(repoId, signal) };
  const history: ReviewHistory = {
    listRuns: (pullId, signal) => api.listRuns(pullId, signal),
    listReviews: (pullId, signal) => api.listReviews(pullId, signal),
  };
  const blast: BlastRadiusReader = { getBlastRadius: (pullId, signal) => api.getBlastRadius(pullId, signal) };
  const pullIds: PullIdCache = new Map();
  const ledger = createRunLedger();
  // A read tool may only mark a delivery, so the server gets that member alone.
  const deliveries: DeliveryMark = {
    markDelivered: (runId, caller, now) => ledger.markDelivered(runId, caller, now),
  };
  const waitSeconds = config.waitSeconds ?? DEFAULT_WAIT_SECONDS;
  // The run use case has the only ports that can start a run. It shares the pull
  // id cache and the run ledger with the read tools, and the server gets it bound.
  const reviewRunPorts: ReviewRunPorts = {
    agents,
    repositories,
    pulls: { ...pulls, getPull: (pullId, signal) => api.getPull(pullId, signal) },
    history,
    starter: { startReview: (pullId, agentId) => api.startReview(pullId, agentId) },
    pullIds,
    ledger,
    clock,
    waitSeconds,
  };
  const runReview: ReviewRun = (request, signal, report, present) =>
    runAgentOnPull(reviewRunPorts, request, signal, report, present);
  return () =>
    createServer({
      agents,
      repositories,
      conventions,
      pulls,
      history,
      blast,
      pullIds,
      ledger: deliveries,
      clock,
      waitSeconds,
      runReview,
    });
}
