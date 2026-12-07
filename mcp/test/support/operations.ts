import type { DevDigestApi } from '../../src/api/client.js';
import { apiAgents } from '../fixtures/agents.js';
import * as f from '../fixtures/reads.js';

export const AGENT_ID = 'dddddddd-0009-4ddd-8ddd-dddddddddddd';
const { signal } = new AbortController();

/** Every adapter operation: how to call it, and a body the API could answer it with. */
export const OPERATIONS: Record<keyof DevDigestApi, { call: (api: DevDigestApi) => Promise<unknown>; body: unknown }> = {
  listAgents: { call: (api) => api.listAgents(signal), body: apiAgents },
  listRepos: { call: (api) => api.listRepos(signal), body: f.apiRepos },
  listPulls: { call: (api) => api.listPulls(f.REPO_ID, signal), body: f.apiPulls },
  getPull: { call: (api) => api.getPull(f.PULL_ID, signal), body: f.apiPullDetail },
  listRuns: { call: (api) => api.listRuns(f.PULL_ID, signal), body: f.apiRuns },
  listReviews: { call: (api) => api.listReviews(f.PULL_ID, signal), body: [f.apiReview] },
  listConventions: { call: (api) => api.listConventions(f.REPO_ID, signal), body: f.apiConventions },
  getBlastRadius: { call: (api) => api.getBlastRadius(f.PULL_ID, signal), body: f.apiBlastRadius },
  startReview: {
    call: (api) => api.startReview(f.PULL_ID, AGENT_ID),
    body: { pr_id: f.PULL_ID, runs: [{ run_id: f.RUN_ID, agent_id: AGENT_ID, agent_name: 'A' }], reviews: [] },
  },
};
export const OPERATION_NAMES = Object.keys(OPERATIONS) as (keyof DevDigestApi)[];
export const READ_NAMES = OPERATION_NAMES.filter((name) => name !== 'startReview');
