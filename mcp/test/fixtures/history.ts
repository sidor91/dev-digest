/**
 * The runs and reviews of one pull request, and a fake API that serves them to
 * `get_findings`. Rows keep every field the real API sends (see reads.ts).
 */
import { FakeApi } from '../fake-api.js';
import { apiAgents } from './agents.js';
import { apiPulls, apiRepos, apiReview, apiRun, PULL_ID, REPO_ID } from './reads.js';

export const runUuid = (n: number): string => `cccccccc-${String(n).padStart(4, '0')}-4ccc-8ccc-cccccccccccc`;

export const runRow = (over: Record<string, unknown> = {}) => ({ ...apiRun, ...over });
export const reviewRow = (over: Record<string, unknown> = {}) => ({ ...apiReview, ...over });
export const findingRow = (over: Record<string, unknown> = {}) => ({ ...apiReview.findings[0]!, ...over });

/** The target is not first, among numbers that only look like it. */
export const PULLS = [
  { ...apiPulls[0]!, id: 'bbbbbbbb-0048-4bbb-8bbb-bbbbbbbbbbbb', number: 48 },
  apiPulls[0]!,
  { ...apiPulls[0]!, id: 'bbbbbbbb-4820-4bbb-8bbb-bbbbbbbbbbbb', number: 4820 },
];
export const REPOS = [apiRepos[1]!, apiRepos[0]!];

export const ARGS = { repo: 'acme/payments-api', pr: 482 } as const;

export const READ_AGENTS = 'GET /agents';
export const READ_REPOS = 'GET /repos';
export const READ_PULLS = `GET /repos/${REPO_ID}/pulls`;
export const READ_RUNS = `GET /pulls/${PULL_ID}/runs`;
export const READ_REVIEWS = `GET /pulls/${PULL_ID}/reviews`;
/** The reads of a call without `agent`, in order. */
export const READS = [READ_REPOS, READ_PULLS, READ_RUNS, READ_REVIEWS];

export interface History {
  readonly runs?: readonly unknown[];
  readonly reviews?: readonly unknown[];
}

export function historyFake({ runs = [runRow()], reviews = [reviewRow()] }: History = {}): FakeApi {
  return new FakeApi()
    .on('GET /agents', { json: apiAgents })
    .on('GET /repos', { json: REPOS })
    .on('GET /repos/:id/pulls', { json: PULLS })
    .on('GET /pulls/:id/runs', { json: runs })
    .on('GET /pulls/:id/reviews', { json: reviews });
}

export const requestsOf = (fake: FakeApi): string[] => fake.requests.map((r) => `${r.method} ${r.path}`);
