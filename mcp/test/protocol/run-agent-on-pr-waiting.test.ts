/**
 * What `run_agent_on_pr` answers when its time runs out or its started run
 * cannot be read, in both protocol eras, through the real API adapter and a fast
 * clock. The timing rules are covered with a driven clock in
 * test/unit/review-run-budget.test.ts. Expected values come from plan sections
 * 4.2, 5 and 6 (E11, E12, E14, E16, E18), criterion C4 and requirement R13.
 */
import { format } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { DevDigestApi } from '../../src/api/client.js';
import type { ReviewRunPorts } from '../../src/application/review-run.js';
import type { FakeApi, Scripted } from '../fake-api.js';
import { SECURITY_ID, securityReviewer } from '../fixtures/agents.js';
import { ARGS, PULLS, requestsOf, runRow } from '../fixtures/history.js';
import { apiPullDetail, PULL_ID, READ_CANARY } from '../fixtures/reads.js';
import { PREPARATION_BEFORE_START } from '../support/failure-texts.js';
import { call, closeSessions, connect, ERAS, singleText, type Era, type ToolResult } from '../support/protocol.js';
import { payloadOf } from '../support/results.js';
import {
  expectAllowedRequests,
  GET_PULLS,
  getPullOf,
  getReviewsOf,
  getRunsOf,
  json,
  NEW_RUN,
  NEXT_RUN,
  OLD_RUN,
  postReviewOf,
  postsOf,
  runAgentServer,
  runFake,
} from '../support/run-agent.js';

const NEXT_WHILE_RUNNING = 'Call get_findings with the same repo and pr and this run_id. Do not start another run.';
const RUNNING = { status: 'running', run_id: NEW_RUN, reuse: 'none', next: NEXT_WHILE_RUNNING };
const STATUS_UNKNOWN = `The status of the review run is unknown. If DevDigest is not running, start it with ./scripts/dev.sh. Then call get_findings with run_id ${NEW_RUN}.`;
const RUN_FAILED =
  'The review run failed. Open DevDigest Studio for the details. Do not start it again automatically, because a new run costs money.';
const RUN_CANCELLED = 'The review run was cancelled. Ask the user before you start a new run.';
const REVIEW_DELETED =
  'The run finished, but its review was deleted from DevDigest. Tell the user, and ask before you start a new run, because it costs money.';

const RUN_ARGS = { ...ARGS, agent: SECURITY_ID } as const;
const SECRET_MESSAGE = 'SECRET-message-of-a-port';

let log: MockInstance<typeof console.error>;
const fakes: FakeApi[] = [];
beforeEach(() => {
  log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await closeSessions();
  await Promise.all(fakes.splice(0).map((f) => f.close()));
});
const logged = () => log.mock.calls.map((args) => format(...args));
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const posted = (fake: FakeApi): boolean => fake.requests.some((request) => request.method === 'POST');

/** The runs of the pull request: an old one, and after a POST the new one as `row` shows it. */
const runsAfterPost = (fake: FakeApi, row: () => Record<string, unknown> | undefined): Scripted =>
  json(() => {
    const old = runRow({ run_id: OLD_RUN, ran_at: '2026-12-03T00:00:00.000Z' });
    const current = posted(fake) ? row() : undefined;
    return { body: current ? [old, runRow({ run_id: NEW_RUN, score: null, blockers: null, ...current })] : [old] };
  });

/**
 * `failing` as the answer to the reads of the runs after the POST number `post`.
 * Until then the reads answer, so that the call gets as far as that POST.
 */
function failingRunsAfterPost(fake: FakeApi, failing: Scripted, post = 1): Scripted {
  return {
    handler: (_req, res) => {
      const posts = postsOf(requestsOf(fake)).length;
      if (posts >= post) {
        res.writeHead(failing.status ?? 200, { 'content-type': 'application/json' });
        res.end(failing.body ?? JSON.stringify(failing.json));
        return;
      }
      // The runs of earlier POSTs have finished, so there is nothing to join.
      const done = [NEW_RUN].slice(0, posts).map((run_id) => runRow({ run_id }));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify([runRow({ run_id: OLD_RUN }), ...done]));
    },
  };
}

async function newFake(): Promise<FakeApi> {
  const fake = runFake();
  fakes.push(await fake.start());
  return fake;
}

/** A fake on which the new run has this status on every read. */
async function fakeWithStatus(status: string): Promise<FakeApi> {
  const fake = await newFake();
  return fake.on('GET /pulls/:id/runs', runsAfterPost(fake, () => ({ status })));
}

async function ask(era: Era, fake: FakeApi, over: Partial<ReviewRunPorts> = {}) {
  return call(await connect(era, runAgentServer(fake.url, over)), 'run_agent_on_pr', { ...RUN_ARGS });
}

/** The text of a failure, which carries no structured content and nothing from the API. */
function failureText(result: ToolResult): string {
  expect(result.isError, 'not a failure').toBe(true);
  expect(result).not.toHaveProperty('structuredContent');
  const everything = `${JSON.stringify(result)}\n${logged().join('\n')}`;
  expect(everything).not.toContain(READ_CANARY);
  expect(everything).not.toContain(SECRET_MESSAGE);
  return singleText(result);
}

/** One POST, and after it nothing but reads of the runs and reviews. */
function expectOneRunOnly(fake: FakeApi): void {
  const requests = requestsOf(fake);
  expect(postsOf(requests)).toEqual([postReviewOf()]);
  for (const request of requests.slice(requests.indexOf(postReviewOf()) + 1)) {
    expect([getRunsOf(), getReviewsOf()]).toContain(request);
  }
  expectAllowedRequests(fake.requests);
}

function expectRunning(result: ToolResult): void {
  const payload = payloadOf(result);
  expect(payload).toStrictEqual(RUNNING);
  expect(singleText(result)).toBe(JSON.stringify(RUNNING));
  expect(logged()).toEqual([]);
}

describe.each(ERAS)('run_agent_on_pr waiting over the %s protocol', (era) => {
  describe('a wait that runs out on a running run', () => {
    it('succeeds with the run id and the next step only, and cancels nothing', async () => {
      const fake = await fakeWithStatus('running');
      expectRunning(await ask(era, fake, { waitSeconds: 20 }));
      expectOneRunOnly(fake);
    });

    it('gives the same for a POST that answers after the wait', async () => {
      const fake = await newFake();
      fake.on('GET /pulls/:id/runs', runsAfterPost(fake, () => ({ status: 'running' })));
      const row = { run_id: NEW_RUN, agent_id: SECURITY_ID, agent_name: securityReviewer.name };
      // The clock runs 20 times fast: the wait of 20 s is 1 s here.
      fake.on('POST /pulls/:id/review', { delayMs: 1300, json: { pr_id: PULL_ID, runs: [row], reviews: [] } });
      expectRunning(await ask(era, fake, { waitSeconds: 20 }));
      expectOneRunOnly(fake);
    });
  });

  describe('a read before the POST that outlasts the preparation limit', () => {
    // Valid answers, so that only their lateness can stop the call.
    it.each([
      ['the pull request list', 'GET /repos/:id/pulls', PULLS, GET_PULLS],
      ['the single pull request', 'GET /pulls/:id', apiPullDetail, getPullOf()],
    ])('refuses with no POST, also once %s has answered', async (_name, route, body, request) => {
      const fake = await newFake();
      // A wait of 10 s is 500 ms here, and its preparation limit 375 ms.
      fake.on(route, { delayMs: 900, json: body });
      const result = await ask(era, fake, { waitSeconds: 10 });
      await pause(900);
      expect(postsOf(requestsOf(fake)), 'a POST after the limit').toEqual([]);
      expect(failureText(result)).toBe(PREPARATION_BEFORE_START);
      expect(requestsOf(fake).at(-1)).toBe(request);
      expectAllowedRequests(fake.requests);
    });
  });

  describe('a wait that ends without the run seen as running', () => {
    it('names the run when its status is one the server does not know', async () => {
      const fake = await fakeWithStatus('queued');
      expect(failureText(await ask(era, fake, { waitSeconds: 20 }))).toBe(STATUS_UNKNOWN);
      expectOneRunOnly(fake);
    });

    it('names the run when the polls keep failing with a server error', async () => {
      const fake = await newFake();
      fake.on('GET /pulls/:id/runs', failingRunsAfterPost(fake, { status: 500, json: { error: READ_CANARY } }));
      expect(failureText(await ask(era, fake, { waitSeconds: 20 }))).toBe(STATUS_UNKNOWN);
      expectOneRunOnly(fake);
    });
  });

  describe('a run that ends without a review', () => {
    it.each([
      ['failed', 'failed', RUN_FAILED],
      ['was cancelled', 'cancelled', RUN_CANCELLED],
      ['is done and has no review', 'done', REVIEW_DELETED],
    ])('keeps the fixed text for a run that %s', async (_name, status, text) => {
      const fake = (await fakeWithStatus(status)).on('GET /pulls/:id/reviews', { json: [] });
      expect(failureText(await ask(era, fake))).toBe(text);
      expectOneRunOnly(fake);
    });

    it('keeps the fixed text for a run that is no longer listed', async () => {
      const fake = await newFake();
      fake.on('GET /pulls/:id/runs', runsAfterPost(fake, () => undefined));
      expect(failureText(await ask(era, fake))).toBe(REVIEW_DELETED);
      expectOneRunOnly(fake);
    });
  });

  describe('a read after the POST that fails for good', () => {
    const answers: [string, Scripted][] = [
      ['404', { status: 404, json: { error: { code: 'not_found', message: READ_CANARY } } }],
      ['403', { status: 403, json: { error: { code: 'forbidden', message: READ_CANARY } } }],
      ['an unreadable 200', { body: `[{"run_id":${READ_CANARY}` }],
    ];
    const routes = ['GET /pulls/:id/runs', 'GET /pulls/:id/reviews'];
    const cases = routes.flatMap((route) => answers.map(([name, answer]) => [name, route, answer] as const));

    /** The new run is done on the first poll, so that the reviews are read too. */
    async function failing(route: string, answer: Scripted): Promise<FakeApi> {
      const fake = await fakeWithStatus('done');
      return fake.on(route, route.endsWith('/runs') ? failingRunsAfterPost(fake, answer) : answer);
    }

    it.each(cases)('with %s on %s names the run, not another call', async (_name, route, answer) => {
      const fake = await failing(route, answer);
      expect(failureText(await ask(era, fake))).toBe(STATUS_UNKNOWN);
      expectOneRunOnly(fake);
      expect(logged().filter((line) => line.includes('internal error'))).toEqual([]);
    });

    it('with a 404 and a cached id resolves nothing again and starts nothing more', async () => {
      const fake = await newFake();
      const factory = runAgentServer(fake.url);
      const run = async () => call(await connect(era, factory), 'run_agent_on_pr', { ...RUN_ARGS });
      payloadOf(await run());

      const first = fake.requests.length;
      fake.on('GET /pulls/:id/runs', failingRunsAfterPost(fake, { status: 404, json: {} }, 2));
      const result = await run();
      const requests = requestsOf(fake).slice(first);
      expect(postsOf(requests)).toEqual([postReviewOf()]);
      const afterPost = requests.slice(requests.indexOf(postReviewOf()) + 1);
      expect(new Set(afterPost)).toEqual(new Set([getRunsOf()]));
      // The second POST of the fake starts the second run id.
      expect(failureText(result)).toBe(STATUS_UNKNOWN.replace(NEW_RUN, NEXT_RUN));
    });

    it.each<[string, 'listRuns' | 'listReviews', Error]>([
      ['runs', 'listRuns', new TypeError(SECRET_MESSAGE)],
      ['reviews', 'listReviews', new RangeError(SECRET_MESSAGE)],
    ])('with a defect on the %s names the run and logs the error name only', async (_name, method, defect) => {
      const fake = await fakeWithStatus('done');
      const api = new DevDigestApi(fake.url);
      const history: ReviewRunPorts['history'] = {
        listRuns: (pullId, signal) => api.listRuns(pullId, signal),
        listReviews: (pullId, signal) => api.listReviews(pullId, signal),
        [method]: async () => {
          // Before the POST nothing is active, as on the fake.
          if (!posted(fake)) return [];
          throw defect;
        },
      };
      const result = await ask(era, fake, { history });
      expect(failureText(result)).toBe(STATUS_UNKNOWN);
      expect(logged()).toEqual([`devdigest-mcp: internal error (${defect.name})`]);
      expect(postsOf(requestsOf(fake))).toEqual([postReviewOf()]);
    });
  });
});
