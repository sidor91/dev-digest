import type { DevDigestApi } from '../../src/api/client.js';
import type { RecordedRequest } from '../fake-api.js';

/**
 * Every tool and the requests it may cause, as `METHOD /route` with `:id` for a
 * UUID or numeric segment. Add a row when a tool is registered; the allowlist
 * test fails for a tool without one.
 */
export const ALLOWED_REQUESTS: Readonly<Record<string, readonly string[]>> = {
  list_agents: ['GET /agents'],
  // The one tool that writes: its POST starts a paid run.
  run_agent_on_pr: [
    'GET /agents',
    'GET /repos',
    'GET /repos/:id/pulls',
    'GET /pulls/:id',
    'GET /pulls/:id/runs',
    'GET /pulls/:id/reviews',
    'POST /pulls/:id/review',
  ],
  // `GET /agents` is sent only with `agent`. Never `GET /pulls/:id`.
  get_findings: [
    'GET /agents',
    'GET /repos',
    'GET /repos/:id/pulls',
    'GET /pulls/:id/runs',
    'GET /pulls/:id/reviews',
  ],
  get_conventions: ['GET /repos', 'GET /repos/:id/conventions'],
  get_blast_radius: ['GET /repos', 'GET /repos/:id/pulls', 'GET /pulls/:id/blast'],
};

/** Every read the API adapter may send, over all its operations (plan section 3). */
export const ADAPTER_READS: readonly string[] = [
  'GET /agents',
  'GET /repos',
  'GET /repos/:id/pulls',
  'GET /pulls/:id',
  'GET /pulls/:id/runs',
  'GET /pulls/:id/reviews',
  'GET /repos/:id/conventions',
  'GET /pulls/:id/blast',
];

/** The one request of each adapter operation. A new operation needs a row. */
export const ADAPTER_REQUESTS: Readonly<Record<keyof DevDigestApi, string>> = {
  listAgents: 'GET /agents',
  listRepos: 'GET /repos',
  listPulls: 'GET /repos/:id/pulls',
  getPull: 'GET /pulls/:id',
  listRuns: 'GET /pulls/:id/runs',
  listReviews: 'GET /pulls/:id/reviews',
  listConventions: 'GET /repos/:id/conventions',
  getBlastRadius: 'GET /pulls/:id/blast',
  startReview: 'POST /pulls/:id/review',
};

/** Only the tool that starts a run may POST, and then at most once per call. */
export const MAX_POSTS_PER_CALL: Readonly<Record<string, number>> = { run_agent_on_pr: 1 };

/** The whole body of the one request that may carry one. */
const AGENT_BODY = /^\{"agentId":"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"\}$/i;

const ID = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d+)$/i;

/** `GET /pulls/<uuid>/runs` becomes `GET /pulls/:id/runs`. The query string is kept. */
export function normalize(request: RecordedRequest): string {
  const [path = '', ...query] = request.path.split('?');
  const route = path.split('/').map((segment) => (ID.test(segment) ? ':id' : segment)).join('/');
  return `${request.method} ${route}${query.length ? `?${query.join('?')}` : ''}`;
}

/** Problems in the requests that one tool caused over `calls` calls. Empty means compliant. */
export function violations(tool: string, calls: number, requests: readonly RecordedRequest[]): string[] {
  const allowed = ALLOWED_REQUESTS[tool];
  const problems: string[] = [];
  if (!allowed) return [`${tool} has no row in ALLOWED_REQUESTS`];
  for (const request of requests) {
    const route = normalize(request);
    if (!allowed.includes(route)) problems.push(`${tool}: ${route} is not allowed`);
    if (tool === 'run_agent_on_pr' && route === 'POST /pulls/:id/review') {
      if (!AGENT_BODY.test(request.body)) problems.push(`${tool}: ${route} body is not the agent id alone`);
    } else if (request.body !== '') problems.push(`${tool}: ${route} sent a body`);
    if (request.path.includes('?')) problems.push(`${tool}: ${route} has a query string`);
    for (const header of ['origin', 'authorization', 'cookie']) {
      if (header in request.headers) problems.push(`${tool}: ${route} sent ${header}`);
    }
  }
  const posts = requests.filter((r) => r.method === 'POST').length;
  const maxPosts = (MAX_POSTS_PER_CALL[tool] ?? 0) * calls;
  if (posts > maxPosts) problems.push(`${tool}: ${posts} POST requests, at most ${maxPosts} allowed`);
  return problems;
}
