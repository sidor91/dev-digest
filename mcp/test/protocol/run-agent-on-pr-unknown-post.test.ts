/**
 * `run_agent_on_pr` when the answer to its POST is lost or unreadable, in both
 * protocol eras, with the real API adapter deciding what is unknown and what is
 * certain, the fake API and a clock that runs 20 times fast. The rules are
 * covered with a driven clock in test/unit/review-run-unknown-*.test.ts.
 * Expected values come from plan sections 4.2 and 6 (E17) and criterion C7.
 */
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FakeApi } from '../fake-api.js';
import { SECURITY_ID, securityReviewer } from '../fixtures/agents.js';
import { ARGS, requestsOf, runRow } from '../fixtures/history.js';
import { PULL_ID, READ_CANARY } from '../fixtures/reads.js';
import { call, closeSessions, connect, ERAS, singleText, type Era, type ToolResult } from '../support/protocol.js';
import { payloadOf } from '../support/results.js';
import {
  expectAllowedRequests,
  GET_AGENTS,
  GET_PULLS,
  GET_REPOS,
  getPullOf,
  getReviewsOf,
  getRunsOf,
  HEAD_SHA,
  json,
  NEW_RUN,
  newReview,
  OLD_RUN,
  postReviewOf,
  postsOf,
  runAgentServer,
  runFake,
} from '../support/run-agent.js';

const RUN_ARGS = { ...ARGS, agent: SECURITY_ID } as const;
const STARTED_AT = '2026-12-02T09:30:00.000Z';
const START_UNKNOWN =
  'The run may have started, but DevDigest did not confirm it. Call get_findings to check. Do not call run_agent_on_pr again before that, because it could start another paid run.';

const fakes: FakeApi[] = [];
beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await closeSessions();
  await Promise.all(fakes.splice(0).map((f) => f.close()));
});

const answer =
  (status: number, headers: Record<string, string> = {}, body = JSON.stringify({ error: READ_CANARY })) =>
  (_req: IncomingMessage, res: ServerResponse): void => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(body);
  };

type Loss = (req: IncomingMessage, res: ServerResponse) => void;
/** The request has arrived, and the connection ends with no answer. */
const dropped: Loss = (req) => void req.socket.destroy();

/** Answers after which a run may have been started. */
const UNKNOWN: [string, Loss][] = [
  ['the connection is dropped', dropped],
  ['a 500', answer(500)],
  ['a 502', answer(502)],
  ['a redirect', answer(302, { location: '/elsewhere' })],
  ['a 421', answer(421)],
  ['an unreadable 200', answer(200, {}, `{"runs":[${READ_CANARY}`)],
  ['a 200 with no run', answer(200, {}, JSON.stringify({ pr_id: PULL_ID, runs: [], reviews: [] }))],
];

/**
 * A fake whose POST ends as `loss` says. With `creates` the run is there all the
 * same. `show` adds it later. A listed run has the status of `state`.
 */
async function lossyFake(loss: Loss, { creates = false, afterMs = 0 } = {}) {
  const fake = await runFake({ reviews: [newReview(NEW_RUN)] }).start();
  fakes.push(fake);
  const state = { status: 'done' };
  let listed = false;
  const show = (): void => void (listed = true);
  fake
    .on('POST /pulls/:id/review', {
      handler: (req, res) => {
        if (creates) show();
        setTimeout(() => loss(req, res), afterMs);
      },
    })
    .on(
      'GET /pulls/:id/runs',
      json(() => {
        const old = runRow({ run_id: OLD_RUN, ran_at: '2026-11-01T00:00:00.000Z' });
        const mine = runRow({
          run_id: NEW_RUN,
          agent_id: SECURITY_ID,
          agent_name: securityReviewer.name,
          status: state.status,
          ran_at: STARTED_AT,
          blockers: state.status === 'done' ? 2 : null,
        });
        return { body: listed ? [old, mine] : [old] };
      }),
    );
  return { fake, state, show };
}

const BEFORE_POST = [GET_AGENTS, GET_REPOS, GET_PULLS, getPullOf(), getRunsOf()];

/** One server factory, so that calls share the process state. */
function caller(era: Era, fake: FakeApi, waitSeconds = 100) {
  const factory = runAgentServer(fake.url, { waitSeconds });
  return async () => {
    const first = fake.requests.length;
    const result = await call(await connect(era, factory), 'run_agent_on_pr', { ...RUN_ARGS });
    return { result, requests: requestsOf(fake).slice(first) };
  };
}

function failureText(result: ToolResult): string {
  expect(result.isError, 'not a failure').toBe(true);
  expect(result).not.toHaveProperty('structuredContent');
  expect(JSON.stringify(result)).not.toContain(READ_CANARY);
  return singleText(result);
}

describe.each(ERAS)('run_agent_on_pr with an unknown POST outcome over the %s protocol', (era) => {
  it.each(UNKNOWN)('after %s reads the runs once, sends no second POST and says so', async (_name, loss) => {
    const { fake } = await lossyFake(loss);
    const { result, requests } = await caller(era, fake)();
    expect(failureText(result)).toBe(START_UNKNOWN);
    expect(requests).toEqual([...BEFORE_POST, postReviewOf(), getRunsOf()]);
    expectAllowedRequests(fake.requests);
  });

  it.each(UNKNOWN)('after %s follows the run that is there, with one POST', async (_name, loss) => {
    const { fake } = await lossyFake(loss, { creates: true });
    const { result, requests } = await caller(era, fake)();
    expect(postsOf(requests)).toEqual([postReviewOf()]);
    expect(result.isError ?? false, 'a failure although the run is there').toBe(false);
    const payload = payloadOf(result);
    expect(payload).toMatchObject({ status: 'done', run_id: NEW_RUN, reuse: 'none', requested_head_sha: HEAD_SHA });
    expect(payload).not.toHaveProperty('warning');
    expect(payload).not.toHaveProperty('started_at');
    expect(requests.slice(0, 7)).toEqual([...BEFORE_POST, postReviewOf(), getRunsOf()]);
    for (const request of requests.slice(7)) expect([getRunsOf(), getReviewsOf()]).toContain(request);
    expectAllowedRequests(fake.requests);
  });

  it('gives the run that shows up later to the next call, with no POST', async () => {
    const { fake, show } = await lossyFake(dropped);
    const run = caller(era, fake);
    expect(failureText((await run()).result)).toBe(START_UNKNOWN);
    show();

    const second = await run();
    expect(postsOf(second.requests), 'a second paid run').toEqual([]);
    expect(payloadOf(second.result)).toMatchObject({
      status: 'done',
      run_id: NEW_RUN,
      reuse: 'recovered',
      requested_head_sha: HEAD_SHA,
      started_at: STARTED_AT,
    });
  });

  it('joins it, with its head and no warning, while it is still running', async () => {
    const { fake, state, show } = await lossyFake(dropped);
    const run = caller(era, fake, 20);
    expect(failureText((await run()).result)).toBe(START_UNKNOWN);
    state.status = 'running';
    show();

    const second = await run();
    expect(postsOf(second.requests), 'a second paid run').toEqual([]);
    const payload = payloadOf(second.result);
    expect(payload).toMatchObject({ status: 'running', run_id: NEW_RUN, reuse: 'active' });
    expect(payload).not.toHaveProperty('warning');
    expect(payload.requested_head_sha, 'taken for a foreign run').not.toBeNull();
  });

  it('makes one POST for two calls at once, and tells both that the run may have started', async () => {
    const { fake } = await lossyFake(dropped, { afterMs: 300 });
    const run = caller(era, fake);
    const results = await Promise.all([run(), run()]);
    expect(postsOf(requestsOf(fake)), 'a second POST').toEqual([postReviewOf()]);
    for (const { result } of results) expect(failureText(result)).toBe(START_UNKNOWN);
  });

  it('asks for a run again with a call made afterwards, when none has shown up', async () => {
    const { fake } = await lossyFake(dropped);
    const run = caller(era, fake);
    failureText((await run()).result);
    const second = await run();
    expect(postsOf(second.requests)).toEqual([postReviewOf()]);
    expect(failureText(second.result)).toBe(START_UNKNOWN);
  });

  it.each<[string, Loss, RegExp]>([
    ['a 400', answer(400), /internal error/],
    ['a 403', answer(403), /refused the host or origin/],
    ['a 404', answer(404), /does not have this pull request/],
    ['a 422', answer(422), /internal error/],
    ['a 429', answer(429, { 'retry-after': '17' }), /This call did not start a run\. Wait 17 seconds/],
  ])('after %s reads nothing more, since nothing was started', async (_name, loss, text) => {
    const { fake } = await lossyFake(loss);
    const { result, requests } = await caller(era, fake)();
    expect(failureText(result)).toMatch(text);
    expect(requests).toEqual([...BEFORE_POST, postReviewOf()]);
  });

  it('reads nothing more when the connection for the POST is refused', async () => {
    const { fake } = await lossyFake(dropped);
    // The server stops listening while it answers the last read before the POST.
    fake.on('GET /pulls/:id/runs', {
      handler: (req, res) => {
        (req.socket as unknown as { server: Server }).server.close();
        res.writeHead(200, { 'content-type': 'application/json', connection: 'close' });
        res.end('[]');
      },
    });
    const { result, requests } = await caller(era, fake)();
    expect(failureText(result)).toMatch(/not reachable\. No run was started/);
    expect(requests).toEqual(BEFORE_POST);
  });
});
