/**
 * After a client gives up on `run_agent_on_pr`, the documented next call reaches
 * the same run or its result, with one POST in all (criterion C21, plan sections
 * 4.2 and 5), in both protocol eras. These are the cases that
 * run-agent-on-pr-delivery.test.ts and run-agent-on-pr-composed.test.ts leave
 * out. All but the cancel before the POST run on a clock that is 20 times fast
 * and that a test can move forward, so that no call has to last 50 s.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReviewRunPorts } from '../../src/application/review-run.js';
import { createServerFactory } from '../../src/composition.js';
import type { FakeApi, RecordedRequest } from '../fake-api.js';
import { SECURITY_ID, securityReviewer } from '../fixtures/agents.js';
import { ARGS, requestsOf, reviewRow, runRow } from '../fixtures/history.js';
import { apiPullDetail, PULL_ID } from '../fixtures/reads.js';
import { normalize, violations } from '../support/allowlist.js';
import { call, closeSessions, connect, ERAS, getTool, type Era } from '../support/protocol.js';
import { payloadOf } from '../support/results.js';
import {
  fastClock,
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

const RUN = 'run_agent_on_pr';
const READ = 'get_findings';
const RUN_ARGS = { ...ARGS, agent: SECURITY_ID } as const;
const STARTED_AT = '2026-12-02T09:30:00.000Z';
const DETAILS = 'Call get_findings with the same repo and pr and this run_id for the summary, reasons and fixes.';
const EARLIER =
  'This is an earlier result for the same commit. Call run_agent_on_pr again only if the user wants a new paid run.';
const NEXT_WHILE_RUNNING = 'Call get_findings with the same repo and pr and this run_id. Do not start another run.';

/** What `get_findings` gives for the run while it has no review. */
const STILL_RUNNING = { status: 'running', run_id: NEW_RUN, next: NEXT_WHILE_RUNNING };

const fakes: FakeApi[] = [];
beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await closeSessions();
  await Promise.all(fakes.splice(0).map((f) => f.close()));
});
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A fake on which a POST starts a run with the status that the test gives it.
 * While the run is running there is no review at all. Once it is done there is
 * its review, after an older one that must not be taken for it.
 */
async function liveFake() {
  const fake = await runFake().start();
  fakes.push(fake);
  const state = {
    status: 'running' as 'running' | 'done',
    /** The POST is answered only when `answerPost` is called. */
    holdPost: false,
    answerPost: (): void => {},
    /** Reads of the runs after a run was listed. */
    polls: 0,
  };
  const listed: string[] = [];
  const row = { run_id: NEW_RUN, agent_id: SECURITY_ID, agent_name: securityReviewer.name };
  const runs = () => {
    if (listed.length > 0) state.polls++;
    const old = runRow({ run_id: OLD_RUN, ran_at: '2026-11-01T00:00:00.000Z' });
    const done = state.status === 'done';
    const mine = listed.map((run_id) =>
      runRow({ run_id, status: state.status, ran_at: STARTED_AT, blockers: done ? 2 : null }),
    );
    return [old, ...mine];
  };
  const older = reviewRow({ run_id: OLD_RUN, summary: 'Older.', created_at: '2026-11-01T00:00:00.000Z' });
  fake
    .on('POST /pulls/:id/review', {
      handler: (_req, res) => {
        const answer = (): void => {
          listed.push(NEW_RUN);
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ pr_id: PULL_ID, runs: [row], reviews: [] }));
        };
        if (state.holdPost) state.answerPost = answer;
        else answer();
      },
    })
    .on('GET /pulls/:id/runs', json(() => ({ body: runs() })))
    .on('GET /pulls/:id/reviews', json(() => ({ body: state.status === 'done' ? [older, newReview(NEW_RUN)] : [] })));
  return { fake, state, runs };
}

type Live = Awaited<ReturnType<typeof liveFake>>;

/** The fast clock, which a test can also move forward. */
function movableClock() {
  const fast = fastClock();
  let moved = 0;
  return {
    now: () => fast.now() + moved,
    sleep: fast.sleep,
    forward: (ms: number): void => void (moved += ms),
  };
}

/** One factory is one process: its servers share the cache and the run ledger. */
const processFor = (fake: FakeApi, over: Partial<ReviewRunPorts> = {}) =>
  runAgentServer(fake.url, over, undefined, { findings: true });

type Factory = () => ReturnType<ReturnType<typeof processFor>>;

/** A call on its own server of the factory. */
async function ask(era: Era, factory: Factory, tool: string, args: object) {
  return call(await connect(era, factory), tool, { ...args });
}

/** A run call that the client cancels once `reached` holds. The server has time to notice. */
async function cancelled(era: Era, factory: Factory, reached: () => boolean) {
  const session = await connect(era, factory);
  await getTool(session, RUN);
  const controller = new AbortController();
  const outcome = session.client
    .callTool({ name: RUN, arguments: { ...RUN_ARGS } }, { signal: controller.signal })
    .then(
      () => 'answered',
      () => 'gave up',
    );
  await vi.waitFor(() => expect(reached()).toBe(true), { timeout: 2000 });
  controller.abort();
  expect(await outcome).toBe('gave up');
  await pause(200);
}

/** Nothing more arrives for longer than two polls of the fast clock: the cancelled call has stopped. */
async function expectQuiet(fake: FakeApi): Promise<void> {
  const before = fake.requests.length;
  await pause(400);
  expect(fake.requests, 'the abandoned call is still sending').toHaveLength(before);
}

/** The requests of one call stayed in the allowlist of its tool. */
function expectAllowed(tool: string, requests: readonly RecordedRequest[]): void {
  expect(requests.length, `${tool} sent nothing`).toBeGreaterThan(0);
  expect(violations(tool, 1, requests)).toEqual([]);
}

/** Makes the next call and checks its allowlist. */
async function next(era: Era, fake: FakeApi, factory: Factory, tool: string, args: object) {
  const from = fake.requests.length;
  const payload = payloadOf(await ask(era, factory, tool, args));
  expectAllowed(tool, fake.requests.slice(from));
  return payload;
}

const expectOnePost = (fake: FakeApi): void =>
  expect(postsOf(requestsOf(fake)), 'paid runs').toEqual([postReviewOf()]);

/** A run call cancelled while it waits for its run, which stays running. */
async function cancelledWhileWaiting(era: Era, { fake, state }: Live, factory: Factory) {
  await cancelled(era, factory, () => state.polls >= 1);
  await expectQuiet(fake);
  expectAllowed(RUN, fake.requests);
  expectOnePost(fake);
}

/** Moves the clock past 50 s once the reads of the runs reach `polls`. */
async function lastPast50s(state: Live['state'], clock: ReturnType<typeof movableClock>, polls: number) {
  await vi.waitFor(() => expect(state.polls).toBeGreaterThanOrEqual(polls), { timeout: 2000 });
  clock.forward(55_000);
}

/**
 * A client that gave up without telling the server: it never cancels, and the
 * test does with the answer only what shows that the case is the one meant. The
 * call lasted past 50 s and ended with the run as `end`.
 */
async function silentlyAbandoned(era: Era, end: 'running' | 'done', { fake, state }: Live) {
  const clock = movableClock();
  // A wait of 60 s ends soon after the clock has moved. A done run needs a poll more.
  const factory = processFor(fake, { clock, waitSeconds: end === 'running' ? 60 : 100 });
  const session = await connect(era, factory);
  const began = clock.now();
  const ignored = call(session, RUN, { ...RUN_ARGS });
  await lastPast50s(state, clock, 1);
  state.status = end;

  expect(payloadOf(await ignored)).toMatchObject({ status: end, run_id: NEW_RUN, reuse: 'none' });
  expect(clock.now() - began, 'how long the abandoned call took').toBeGreaterThan(50_000);
  expectAllowed(RUN, fake.requests);
  expectOnePost(fake);
  return { clock, factory };
}

describe.each(ERAS)('after a client gave up on run_agent_on_pr, over the %s protocol', (era) => {
  describe('by cancelling while the call waited, with the run still running', () => {
    it.each([
      ['the same process', 'without run_id', {}],
      ['the same process', 'with run_id', { run_id: NEW_RUN }],
      ['a restarted server', 'without run_id', {}],
      ['a restarted server', 'with run_id', { run_id: NEW_RUN }],
    ])('get_findings of %s %s names that run as running', async (where, _how, extra) => {
      const live = await liveFake();
      const factory = processFor(live.fake, { waitSeconds: 20 });
      await cancelledWhileWaiting(era, live, factory);

      // A restart is a new factory: nothing cached, nothing remembered.
      const asked = where === 'the same process' ? factory : processFor(live.fake, { waitSeconds: 20 });
      const payload = await next(era, live.fake, asked, READ, { ...ARGS, ...extra });
      expect(payload).toStrictEqual(STILL_RUNNING);
      expectOnePost(live.fake);
    });

    it('run_agent_on_pr of the same process joins that run, with no warning', async () => {
      const live = await liveFake();
      const factory = processFor(live.fake, { waitSeconds: 20 });
      await cancelledWhileWaiting(era, live, factory);

      const payload = await next(era, live.fake, factory, RUN, RUN_ARGS);
      // No `warning` and no `requested_head_sha: null`: the run is this process's own.
      expect(payload).toStrictEqual({ status: 'running', run_id: NEW_RUN, reuse: 'active', next: NEXT_WHILE_RUNNING });
      expectOnePost(live.fake);
    });
  });

  describe('by cancelling while the POST was out', () => {
    it.each(['running', 'done'] as const)('get_findings of the same process reaches that run, %s', async (status) => {
      const live = await liveFake();
      const { fake, state } = live;
      state.holdPost = true;
      const factory = processFor(fake, { waitSeconds: 20 });
      await cancelled(era, factory, () => postsOf(requestsOf(fake)).length === 1);
      state.status = status;
      state.answerPost();
      await expectQuiet(fake);
      expectAllowed(RUN, fake.requests);

      // The client has no run_id: the call was cancelled before it could answer.
      const payload = await next(era, fake, factory, READ, ARGS);
      if (status === 'running') expect(payload).toStrictEqual(STILL_RUNNING);
      else {
        expect(payload).toMatchObject({ status: 'done', run_id: NEW_RUN, total: 2 });
        expect(payload).not.toHaveProperty('running_run_id');
      }
      expectOnePost(fake);
    });
  });

  describe('without sending any cancellation, with the call lasting past 50 s', () => {
    it('run_agent_on_pr gives the done result as recovered, and get_findings the same run', async () => {
      const live = await liveFake();
      const { factory } = await silentlyAbandoned(era, 'done', live);

      const again = await next(era, live.fake, factory, RUN, RUN_ARGS);
      expect(again).toMatchObject({
        status: 'done',
        run_id: NEW_RUN,
        reuse: 'recovered',
        requested_head_sha: HEAD_SHA,
        started_at: STARTED_AT,
        total: 2,
        next: `${DETAILS} ${EARLIER}`,
      });
      expect(again).not.toHaveProperty('warning');
      expect(await next(era, live.fake, factory, READ, ARGS)).toMatchObject({ status: 'done', run_id: NEW_RUN });
      expectOnePost(live.fake);
    });

    it('get_findings, as the next call, gives the done result with and without run_id', async () => {
      const live = await liveFake();
      const { factory } = await silentlyAbandoned(era, 'done', live);

      for (const args of [ARGS, { ...ARGS, run_id: NEW_RUN }]) {
        const payload = await next(era, live.fake, factory, READ, args);
        expect(payload).toMatchObject({ status: 'done', run_id: NEW_RUN, total: 2 });
        expect(payload).not.toHaveProperty('running_run_id');
      }
      expectOnePost(live.fake);
    });

    it('run_agent_on_pr joins the run that is still running, and get_findings names it', async () => {
      const live = await liveFake();
      const { clock, factory } = await silentlyAbandoned(era, 'running', live);

      const from = live.fake.requests.length;
      const joining = ask(era, factory, RUN, RUN_ARGS);
      // Its choosing read and one poll, then its wait runs out.
      await lastPast50s(live.state, clock, live.state.polls + 2);
      expect(payloadOf(await joining)).toStrictEqual({
        status: 'running',
        run_id: NEW_RUN,
        reuse: 'active',
        next: NEXT_WHILE_RUNNING,
      });
      expectAllowed(RUN, live.fake.requests.slice(from));

      expect(await next(era, live.fake, factory, READ, ARGS)).toStrictEqual(STILL_RUNNING);
      expectOnePost(live.fake);
    });

    it('get_findings, as the next call, names the run that is still running', async () => {
      const live = await liveFake();
      const { factory } = await silentlyAbandoned(era, 'running', live);

      expect(await next(era, live.fake, factory, READ, ARGS)).toStrictEqual(STILL_RUNNING);
      expectOnePost(live.fake);
    });
  });

  // The pull request read comes before the turn, the runs read is made inside it.
  describe.each(['GET /pulls/:id', 'GET /pulls/:id/runs'])('by cancelling before the POST, during %s', (held) => {
    it('the next run_agent_on_pr of the composed server makes the one POST', async () => {
      const { fake, runs } = await liveFake();
      let asked = 0;
      let answerLate = (): void => {};
      fake.on(held, {
        handler: (_req, res) => {
          const answer = (): void => {
            const body = held.endsWith('/runs') ? runs() : { ...apiPullDetail, head_sha: HEAD_SHA };
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify(body));
          };
          // The read of the call that gives up is answered only after the cancel.
          if (asked++ === 0) answerLate = answer;
          else answer();
        },
      });
      // The real clock: a call that cannot get its turn fails after 1.5 s.
      const factory = createServerFactory({ apiUrl: fake.url, waitSeconds: 2 });
      await cancelled(era, factory, () => asked === 1);
      answerLate();
      await pause(200);
      expect(postsOf(requestsOf(fake)), 'a POST of the cancelled call').toEqual([]);
      expectAllowed(RUN, fake.requests);
      expect(normalize(fake.requests.at(-1)!), 'the read that was cut').toBe(held);

      const payload = await next(era, fake, factory, RUN, RUN_ARGS);
      expect(payload).toStrictEqual({ status: 'running', run_id: NEW_RUN, reuse: 'none', next: NEXT_WHILE_RUNNING });
      expectOnePost(fake);
    });
  });
});
