import type { Client } from '@modelcontextprotocol/client';
import { expect } from 'vitest';
import { startedReviewSchema } from '../../src/api/schemas.js';
import { requireKeyless } from './guard.js';

// What the built server must answer over a freshly migrated and seeded API
// (server/src/db/seed.ts and seed-test-quality.ts). Expected values are written
// out here and not imported from src/, so that a changed text fails the suite.
// The one import from src/ is a schema: it is the shape that the server consumes.

/** An answer to a POST of the server, as the forwarder of the suite saw it. */
export interface PostAnswer {
  readonly status: number;
  readonly body: string;
}

export interface Smoke {
  /** Connected to a server that reaches the API at `apiUrl` through the forwarder. */
  readonly client: Pick<Client, 'callTool'>;
  /** The API itself, for the reads and the keyless check of the suite. */
  readonly apiUrl: string;
  /** One entry for each POST of the server. */
  readonly posts: readonly PostAnswer[];
}

/** The longest the last scenario may take. A run without keys fails within seconds. */
export const RUN_TIMEOUT_MS = 120_000;

const REPO = 'acme/payments-api';
const PR = 482;
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const AGENTS = ['General Reviewer', 'Performance Reviewer', 'Security Reviewer', 'Test Quality Reviewer'];
const AGENT_FIELDS = ['avg_cost_usd', 'description', 'enabled', 'id', 'model', 'name'];

const REPO_NOT_FOUND = `This repository is not in DevDigest. Add it in DevDigest Studio, then call the tool again. Known repositories: ${REPO}.`;
const PULL_NOT_FOUND =
  'DevDigest does not have this pull request. Find its number with gh pr list --repo owner/name. If the number is right, check the GitHub token in DevDigest Studio. Only the 50 most recently updated or already imported pull requests are visible.';
const AGENT_NOT_FOUND = 'Agent not found. Call list_agents and pass an id from its result.';
const RUN_NOT_IN_PULL = 'This run_id does not belong to the pull request. Call get_findings without run_id.';
const RUN_FAILED =
  'The review run failed. Open DevDigest Studio for the details. Do not start it again automatically, because a new run costs money.';

type ToolResult = Awaited<ReturnType<Client['callTool']>>;
type Json = Record<string, any>;

function textOf(result: ToolResult): string {
  const content = result.content as { type: string; text: string }[];
  expect(content).toHaveLength(1);
  expect(content[0]!.type).toBe('text');
  return content[0]!.text;
}

/** The payload of a success. */
async function succeed({ client }: Smoke, name: string, args: Json = {}): Promise<Json> {
  const result = await client.callTool({ name, arguments: args });
  const text = textOf(result);
  expect(result.isError ?? false, `${name} failed: ${text}`).toBe(false);
  expect(text).toBe(JSON.stringify(result.structuredContent));
  return result.structuredContent as Json;
}

/** The text of a failure, which carries no structured content. */
function failureText(result: ToolResult): string {
  const text = textOf(result);
  expect(result.isError, `expected a failure: ${text}`).toBe(true);
  expect(result.structuredContent).toBeUndefined();
  return text;
}

/** A read of the API by the suite itself, to check what the server did. */
async function readApi(apiUrl: string, path: string): Promise<any> {
  const response = await fetch(`${apiUrl}${path}`, { redirect: 'error', signal: AbortSignal.timeout(10_000) });
  expect(response.status, `GET ${path}`).toBe(200);
  return response.json();
}

async function seededPullId(apiUrl: string): Promise<string> {
  const repos = (await readApi(apiUrl, '/repos')) as Json[];
  const repo = repos.find(({ owner, name }) => `${owner}/${name}` === REPO);
  expect(repo, `${REPO} is not seeded`).toBeDefined();
  const pulls = (await readApi(apiUrl, `/repos/${repo!.id}/pulls`)) as Json[];
  const pull = pulls.find(({ number }) => number === PR);
  expect(pull, `pull request ${PR} is not seeded`).toBeDefined();
  return pull!.id;
}

export async function listsTheSeededAgents(smoke: Smoke): Promise<void> {
  const payload = await succeed(smoke, 'list_agents');
  expect(payload).toMatchObject({ total: AGENTS.length, omitted: 0 });
  const agents = payload.agents as Json[];
  expect(agents.map(({ name }) => name)).toEqual(AGENTS);
  for (const agent of agents) {
    expect(Object.keys(agent).sort()).toEqual(AGENT_FIELDS);
    expect(agent).toMatchObject({ model: 'deepseek/deepseek-v4-flash', enabled: true, avg_cost_usd: null });
    expect(agent.id).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    expect(agent.description).toBeTruthy();
  }
}

export async function givesTheSeededReview(smoke: Smoke): Promise<void> {
  const payload = await succeed(smoke, 'get_findings', { repo: REPO, pr: PR });
  expect(payload).toMatchObject({
    status: 'done',
    run_id: null,
    verdict: 'request_changes',
    score: 61,
    blockers: null,
    total: 2,
    omitted: 0,
    dismissed: 0,
  });
  expect(payload.findings).toHaveLength(2);
  expect(payload.findings).toMatchObject([
    { severity: 'CRITICAL', file: 'src/config.ts', lines: '12-12', title: 'Hardcoded Stripe secret key in commit' },
    { severity: 'WARNING', file: 'src/api/users.ts', lines: '45-52', title: 'N+1 query in user list endpoint' },
  ]);
}

export async function givesNoConventions(smoke: Smoke): Promise<void> {
  const payload = await succeed(smoke, 'get_conventions', { repo: REPO });
  expect(payload).toMatchObject({
    repo: REPO,
    conventions: [],
    total: 0,
    omitted: 0,
    pending: 0,
    next: 'Accept conventions for this repository in DevDigest Studio.',
  });
}

/** Whatever the index of the seeded repository holds, the route answers with a map. */
export async function givesABlastRadiusMap({ client }: Smoke): Promise<void> {
  const result = await client.callTool({ name: 'get_blast_radius', arguments: { repo: REPO, pr: PR } });
  const text = textOf(result);
  expect(result.isError ?? false, `get_blast_radius failed: ${text}`).toBe(false);
  const map = result.structuredContent as Json;
  expect(typeof map.summary).toBe('string');
  expect(Array.isArray(map.changed_symbols), 'changed_symbols').toBe(true);
  expect(Array.isArray(map.downstream), 'downstream').toBe(true);
  expect(text.startsWith(map.summary)).toBe(true);
}

export async function explainsUnknownValues({ client }: Smoke): Promise<void> {
  const cases: readonly [string, Json, string][] = [
    ['get_conventions', { repo: 'acme/not-in-devdigest' }, REPO_NOT_FOUND],
    ['get_findings', { repo: REPO, pr: 999_999 }, PULL_NOT_FOUND],
    ['get_findings', { repo: REPO, pr: PR, agent: UNKNOWN_ID }, AGENT_NOT_FOUND],
    ['get_findings', { repo: REPO, pr: PR, run_id: UNKNOWN_ID }, RUN_NOT_IN_PULL],
  ];
  for (const [name, args, expected] of cases) {
    expect(failureText(await client.callTool({ name, arguments: args })), `${name} ${JSON.stringify(args)}`).toBe(expected);
  }
}

/**
 * The only scenario that writes, so it runs last. Without a key the executor
 * cannot build the provider and marks the run failed.
 */
export async function endsAKeylessRunAsFailed(smoke: Smoke): Promise<void> {
  const { client, apiUrl, posts } = smoke;
  const runs = `/pulls/${await seededPullId(apiUrl)}/runs`;
  expect(await readApi(apiUrl, runs), 'a freshly seeded pull request has no run').toEqual([]);
  const agents = (await succeed(smoke, 'list_agents')).agents as Json[];
  const security = agents.find(({ name }) => name === 'Security Reviewer');
  expect(security, 'Security Reviewer is not listed').toBeDefined();

  // Asked again right before the one call that could cost money.
  await requireKeyless(apiUrl);
  const result = await client.callTool(
    { name: 'run_agent_on_pr', arguments: { repo: REPO, pr: PR, agent: security!.id } },
    { timeout: RUN_TIMEOUT_MS },
  );
  expect(failureText(result)).toBe(RUN_FAILED);

  const listed = (await readApi(apiUrl, runs)) as Json[];
  expect(listed).toHaveLength(1);
  expect(listed[0]).toMatchObject({ agent_id: security!.id, status: 'failed' });

  // A server that cannot read the answer of the POST finds the run in the run list
  // and ends the same way, so the answer itself is checked.
  expect(posts, 'the server sends one POST').toHaveLength(1);
  const { status, body } = posts[0]!;
  // 2xx, as the server accepts.
  expect(Math.floor(status / 100), `the status ${status} of POST /pulls/:id/review`).toBe(2);
  const started = startedReviewSchema.safeParse(JSON.parse(body));
  expect(started.error, 'the server cannot read the answer of POST /pulls/:id/review').toBeUndefined();
  expect(started.data!.runs[0].run_id, 'the run id of the answer').toBe(listed[0]!.run_id);
}
