import type { Client } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it } from 'vitest';
import { connect } from '../api-smoke/connect.js';
import { endsAKeylessRunAsFailed, type Smoke } from '../api-smoke/scenarios.js';
import { FakeApi } from '../fake-api.js';
import { SECURITY_ID, securityReviewer } from '../fixtures/agents.js';
import { PULLS, REPOS, runRow, runUuid } from '../fixtures/history.js';
import { apiPullDetail, PULL_ID, REPO_ID } from '../fixtures/reads.js';
import { cleanupAll } from '../support/stdio.js';

// C16: the server reads only the run id of `POST /pulls/:id/review`, and that route
// declares no response schema, so only the API smoke can notice that it changed.
// The last scenario runs here against a stand-in API, with the built server between
// them, so the answer of the POST really goes through the server.

const STATUS = 'GET /settings/secrets-status';
const START = `POST /pulls/${PULL_ID}/review`;
/** What the server reads in a `run_agent_on_pr` call before it starts a run. */
const PREPARATION = [
  'GET /agents',
  'GET /repos',
  `GET /repos/${REPO_ID}/pulls`,
  `GET /pulls/${PULL_ID}`,
  `GET /pulls/${PULL_ID}/runs`,
];
const NEW_RUN = runUuid(100);
const STARTED = { agent_id: SECURITY_ID, agent_name: 'Security Reviewer' };

/** The whole answer of the real route, with the fields the server does not read. */
const answer = (runs: unknown) => ({ pr_id: PULL_ID, runs, reviews: [] });

let api: FakeApi | undefined;
let client: Client | undefined;
afterEach(async () => {
  await client?.close();
  client = undefined;
  cleanupAll();
  await api?.close();
  api = undefined;
});

/** An API without keys. The run of the POST is listed, as failed, from the POST on. */
async function standInApi(postAnswer: unknown): Promise<FakeApi> {
  let started = false;
  const json = (body: () => unknown) => ({
    handler: (_req: unknown, res: import('node:http').ServerResponse) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body()));
    },
  });
  return new FakeApi()
    .on(STATUS, { json: { openai: false, anthropic: false, openrouter: false, github: false } })
    .on('GET /agents', { json: [securityReviewer] })
    .on('GET /repos', { json: REPOS })
    .on('GET /repos/:id/pulls', { json: PULLS })
    .on('GET /pulls/:id', { json: apiPullDetail })
    .on(
      'GET /pulls/:id/runs',
      json(() => (started ? [runRow({ run_id: NEW_RUN, status: 'failed', score: null, blockers: null })] : [])),
    )
    .on(
      'POST /pulls/:id/review',
      json(() => {
        started = true;
        return postAnswer;
      }),
    )
    .start();
}

/** What api-smoke.test.ts gives its scenarios, connected the way it connects. */
async function connectAsTheSuiteDoes(apiUrl: string): Promise<Smoke> {
  const connection = await connect(apiUrl);
  client = connection.client;
  return connection.smoke;
}

/** Runs the scenario that starts a run, and says how it ended and what the API got. */
async function runScenario(postAnswer: unknown) {
  api = await standInApi(postAnswer);
  const smoke = await connectAsTheSuiteDoes(api.url);
  const outcome = await endsAKeylessRunAsFailed(smoke).then(
    () => 'the scenario passed',
    (error: unknown) => `the scenario failed: ${String(error)}`,
  );
  const sent = api.requests.map(({ method, path }) => `${method} ${path}`);
  return { outcome, sent };
}

/** One POST, with nothing but the reads of its own call after the keyless check. */
function expectOneGuardedPost(sent: readonly string[]): void {
  expect(sent.filter((request) => request.startsWith('POST '))).toEqual([START]);
  const beforePost = sent.slice(0, sent.indexOf(START));
  expect(beforePost).toContain(STATUS);
  expect(beforePost.slice(beforePost.lastIndexOf(STATUS) + 1)).toEqual(PREPARATION);
}

describe('the API smoke and the answer of POST /pulls/:id/review', { timeout: 30_000 }, () => {
  it('passes when the answer gives the run id where the server reads it', async () => {
    const { outcome, sent } = await runScenario(answer([{ run_id: NEW_RUN, ...STARTED }]));
    expectOneGuardedPost(sent);
    expect(outcome).toBe('the scenario passed');
  });

  it.each([
    ['names the run id `id`', answer([{ id: NEW_RUN, ...STARTED }])],
    ['lists the runs under another key', { pr_id: PULL_ID, started: [{ run_id: NEW_RUN, ...STARTED }], reviews: [] }],
    ['gives a run id that is not a UUID', answer([{ run_id: 'run-100', ...STARTED }])],
  ])('fails when the answer %s, although the run list shows the failed run', async (_drift, postAnswer) => {
    const { outcome, sent } = await runScenario(postAnswer);
    expectOneGuardedPost(sent);
    expect(outcome).toMatch(/^the scenario failed: /);
  });
});
