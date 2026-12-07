/**
 * Which results `runAgentOnPull` gives again without a new paid run, with stub
 * ports and a clock that the test drives. A result counts as delivered when the
 * caller had not cancelled and the call took less than 50 s from its entry.
 * Expected values come from plan section 4.2 (delivery and recovered) and
 * criteria C6 and C21, and from the user's decisions of 2026-12-04. Abort points
 * and `present` are in review-run-abort.test.ts, and what `readFindings` marks
 * as delivered is in findings-delivery.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { Failure, type FailureKind } from '../../src/application/failures.js';
import type { RunStatus } from '../../src/application/ports.js';
import { reviewRecord } from '../fixtures/reads.js';
import {
  endedCallAt,
  expectFailure,
  expectNewRun,
  expectRecovered,
  MINUTE,
  undelivered,
} from '../support/delivery.js';
import {
  AGENT,
  FOREIGN_RUN,
  foreignRun,
  HEAD,
  NEW_RUN,
  newWorld,
  NEXT_HEAD,
  NEXT_RUN,
  OTHER_AGENT,
  OTHER_PULL,
  PULL,
} from '../support/shared-runs.js';

describe('runAgentOnPull on whether its result was delivered', () => {
  it('counts a quick answer as delivered, so the next call starts a run', async () => {
    const world = newWorld();
    await world.ask();
    await expectNewRun(world);
  });

  it('counts a call of 49.999 s as delivered', async () => {
    const world = newWorld();
    const first = await endedCallAt(world, 49_999);
    expect(first.value).toMatchObject({ status: 'done', runId: NEW_RUN });
    await expectNewRun(world);
  });

  it.each([50_000, 60_000])('does not count a call of %i ms, and gives its result again', async (ms) => {
    const world = newWorld();
    const first = await endedCallAt(world, ms);
    expect(first.value).toMatchObject({ status: 'done', runId: NEW_RUN, reuse: 'none' });
    await expectRecovered(world);
  });

  it('counts the 50 s from the entry of the call, not from the start of the run', async () => {
    const world = newWorld();
    const agents = world.hold('listAgents');
    const call = await world.start();
    await world.advance(45_000);
    agents.release();
    await world.finish(call);
    // The run was started 45 s in and was done 6 s later: 51 s in all.
    expect(call.endedAt).toBe(51_000);
    await expectRecovered(world);
  });

  it('does not count a result that was ready after the caller had cancelled', async () => {
    const world = newWorld();
    const reviews = world.hold('listReviews', { deaf: true });
    const call = await world.start();
    await world.advance(6_000);
    call.abort();
    reviews.release();
    await world.finish(call);
    await expectRecovered(world);
  });
});

describe('runAgentOnPull giving an undelivered result again', () => {
  it('does so at once, with no POST and no report of a start, and only once', async () => {
    const world = await undelivered();
    await world.advance(1_000);
    const from = world.clock.time;
    const { value, error, stages } = await world.ask();
    expect(world.posts(), 'a second paid run').toHaveLength(1);
    expect(error).toBeUndefined();
    expect(value).toMatchObject({
      status: 'done',
      runId: NEW_RUN,
      reuse: 'recovered',
      requestedHeadSha: HEAD,
      review: { ...reviewRecord, runId: NEW_RUN, agentId: AGENT, agentName: 'Name on the review' },
      agentName: 'Name on the review',
      blockers: 2,
    });
    expect(world.clock.time, 'waited for a finished run').toBe(from);
    expect(stages).not.toContain('started');
    await expectNewRun(world);
  });

  it('counts a replay of 49.999 s as delivered', async () => {
    const world = await undelivered();
    const replay = await endedCallAt(world, 49_999);
    expect(world.posts(), 'a second paid run').toHaveLength(1);
    expect(replay.value).toMatchObject({ runId: NEW_RUN, reuse: 'recovered' });
    await expectNewRun(world);
  });

  it('gives it once more after a replay of 50 s', async () => {
    const world = await undelivered();
    const replay = await endedCallAt(world, 50_000);
    expect(world.posts(), 'a second paid run').toHaveLength(1);
    expect(replay.value).toMatchObject({ runId: NEW_RUN, reuse: 'recovered' });
    await expectRecovered(world);
    await expectNewRun(world);
  });

  it('gives it once more after a replay that the caller cancelled', async () => {
    const world = await undelivered();
    world.hold('listReviews');
    const replay = await world.start();
    expect(world.posts(), 'a second paid run').toHaveLength(1);
    expect(replay.settled).toBe(false);
    replay.abort();
    await world.finish(replay);
    expect((replay.error as Error).name).toBe('AbortError');
    await expectRecovered(world);
  });

  it('gives it once more when the replay was ready after the caller had cancelled', async () => {
    const world = await undelivered();
    const reviews = world.hold('listReviews', { deaf: true });
    const replay = await world.start();
    expect(world.posts(), 'a second paid run').toHaveLength(1);
    replay.abort();
    reviews.release();
    await world.finish(replay);
    await expectRecovered(world);
  });

  it.each<[string, Error]>([
    ['incompatible', new Failure('incompatible')],
    ['forbidden_host', new Failure('forbidden_host')],
    ['a TypeError', new TypeError('SECRET-message-of-a-port')],
  ])('says the status is unknown when its review cannot be read (%s), and keeps it', async (_name, error) => {
    const world = await undelivered();
    world.state.broken.listReviews = error;
    const replay = await world.ask();
    expect(world.posts()).toHaveLength(1);
    expectFailure(replay.error, 'status_unknown', NEW_RUN);
    delete world.state.broken.listReviews;
    await expectRecovered(world);
  });

  it('says the status is unknown when a tolerated failure lasts to the end of the wait, and keeps it', async () => {
    const world = await undelivered();
    world.state.broken.listReviews = new Failure('server_error');
    const replay = await world.ask();
    expect(world.posts()).toHaveLength(1);
    expectFailure(replay.error, 'status_unknown', NEW_RUN);
    delete world.state.broken.listReviews;
    await expectRecovered(world);
  });

  it('reads on past a tolerated failure and gives the result', async () => {
    const world = await undelivered();
    world.state.broken.listReviews = new Failure('server_error');
    const replay = await world.start();
    expect(world.posts(), 'a second paid run').toHaveLength(1);
    await world.advance(7_000);
    delete world.state.broken.listReviews;
    await world.finish(replay);
    expect(replay.value).toMatchObject({ status: 'done', runId: NEW_RUN, reuse: 'recovered' });
    expect(world.posts()).toHaveLength(1);
  });
});

describe('runAgentOnPull on what is not a delivery', () => {
  it('gives the result of a run that an earlier call only saw running', async () => {
    const world = newWorld({ runLasts: 15_000, waitSeconds: 10 });
    expect((await world.ask()).value).toMatchObject({ status: 'running', runId: NEW_RUN });
    await world.advance(10_000);
    await expectRecovered(world);
  });

  it('gives the result of a run whose status an earlier call could not tell', async () => {
    const world = newWorld({ waitSeconds: 10 });
    const posting = world.hold('startReview');
    const first = await world.start();
    world.state.broken.listRuns = new Failure('server_error');
    posting.release();
    await world.finish(first);
    expectFailure(first.error, 'status_unknown', NEW_RUN);
    delete world.state.broken.listRuns;
    await world.advance(1_000);
    await expectRecovered(world);
  });

  it('gives it after a call that joined that run and was too slow', async () => {
    const world = newWorld({ runLasts: 15_000, waitSeconds: 10 });
    expect((await world.ask()).value).toMatchObject({ status: 'running' });
    // Waits no longer than 10 s, so the slow part is its read of the review.
    const reviews = world.hold('listReviews', { deaf: true });
    const joined = await world.start();
    await world.advance(50_000);
    reviews.release();
    await world.finish(joined);
    expect(joined.value).toMatchObject({ status: 'done', runId: NEW_RUN, reuse: 'active' });
    await expectRecovered(world);
  });

  it('counts a quick answer to a call that joined the run as its delivery', async () => {
    const world = newWorld({ runLasts: 15_000, waitSeconds: 10 });
    await world.ask();
    expect((await world.ask()).value).toMatchObject({ status: 'done', runId: NEW_RUN, reuse: 'active' });
    await expectNewRun(world);
  });
});

describe('runAgentOnPull on which result it gives again', () => {
  it('starts a run at once on a new head, and still has the result of the old one', async () => {
    const world = await undelivered();
    world.state.head = NEXT_HEAD;
    const pushed = await world.ask();
    expect(world.posts()).toHaveLength(2);
    expect(pushed.value).toMatchObject({ runId: NEXT_RUN, reuse: 'none', requestedHeadSha: NEXT_HEAD });

    // The branch is back where it was.
    world.state.head = HEAD;
    await world.advance(1_000);
    const back = await world.ask();
    expect(world.posts()).toHaveLength(2);
    expect(back.value).toMatchObject({ runId: NEW_RUN, reuse: 'recovered', requestedHeadSha: HEAD });
  });

  it.each<[string, { agent?: string; pr?: number }, [string, string]]>([
    ['another agent', { agent: OTHER_AGENT }, [PULL, OTHER_AGENT]],
    ['another pull request', { pr: 48 }, [OTHER_PULL, AGENT]],
  ])('does not give it to a call for %s', async (_name, over, post) => {
    const world = await undelivered();
    const { value } = await world.ask(over);
    expect(world.posts()).toEqual([[PULL, AGENT], post]);
    expect(value).toMatchObject({ runId: NEXT_RUN, reuse: 'none' });
  });

  it('never gives again the result of a run that it joined and did not start', async () => {
    const world = newWorld({ foreign: [foreignRun()] });
    const joined = await endedCallAt(world, 50_000);
    expect(joined.value).toMatchObject({ runId: FOREIGN_RUN, reuse: 'active' });
    expect(world.posts()).toEqual([]);
    await world.advance(1_000);
    const next = await world.ask();
    expect(world.posts()).toHaveLength(1);
    expect(next.value).toMatchObject({ runId: NEW_RUN, reuse: 'none' });
  });

  it('joins an active run made elsewhere first, and gives its own result after that', async () => {
    const world = await undelivered();
    world.runs.unshift(foreignRun({ endsAt: world.clock.time + 6_000 }));
    const joined = await world.ask();
    expect(joined.value).toMatchObject({ runId: FOREIGN_RUN, reuse: 'active', requestedHeadSha: null });
    expect(world.posts()).toHaveLength(1);
    await expectRecovered(world);
  });

  it('keeps it for 29 minutes', async () => {
    const world = await undelivered();
    world.clock.time += 29 * MINUTE;
    await expectRecovered(world);
  });

  it('has forgotten it after 31 minutes', async () => {
    const world = await undelivered();
    world.clock.time += 31 * MINUTE;
    await expectNewRun(world);
  });
});

const ENDINGS: [string, RunStatus | 'gone', boolean, FailureKind][] = [
  ['failed', 'failed', false, 'run_failed'],
  ['was cancelled', 'cancelled', false, 'run_cancelled'],
  ['is done without its review', 'done', true, 'review_deleted'],
  ['is no longer listed', 'gone', false, 'review_deleted'],
];

describe('runAgentOnPull on an undelivered run that ended without a result', () => {
  /** The first call stopped while the run was running, and the run has ended this way since. */
  async function endedUnseen(end: RunStatus | 'gone', noReviews: boolean) {
    const world = newWorld();
    const first = await world.start();
    expect(world.posts()).toHaveLength(1);
    first.abort();
    await world.finish(first);
    world.runOf(NEW_RUN).end = end;
    world.state.noReviews = noReviews;
    await world.advance(10_000);
    return world;
  }

  /** The next call says how the run ended, and starts nothing. */
  async function expectEnding(world: ReturnType<typeof newWorld>, kind: FailureKind, posts = 1) {
    const { error } = await world.ask();
    expect(world.posts(), 'a second paid run').toHaveLength(posts);
    expectFailure(error, kind);
  }

  it.each(ENDINGS)('says once, with no POST, that the run %s', async (_name, end, noReviews, kind) => {
    const world = await endedUnseen(end, noReviews);
    await expectEnding(world, kind);
    world.state.noReviews = false;
    await expectNewRun(world);
  });

  it('says it again after saying it too slowly', async () => {
    const world = await endedUnseen('failed', false);
    const runs = world.hold('listRuns');
    const slow = await world.start();
    await world.advance(50_000);
    runs.release();
    await world.finish(slow);
    expect(world.posts(), 'a second paid run').toHaveLength(1);
    expectFailure(slow.error, 'run_failed');
    await expectEnding(world, 'run_failed');
    await expectNewRun(world);
  });

  it('says it again when the caller had cancelled before it was known', async () => {
    const world = await endedUnseen('failed', false);
    const runs = world.hold('listRuns', { deaf: true });
    const cancelled = await world.start();
    cancelled.abort();
    runs.release();
    await world.finish(cancelled);
    await expectEnding(world, 'run_failed');
  });

  it.each(ENDINGS)('does not repeat it when the first call said in time that the run %s', async (_name, end, noReviews, kind) => {
    const world = newWorld();
    world.state.noReviews = noReviews;
    const first = await world.start();
    world.runOf(NEW_RUN).end = end;
    await world.finish(first);
    expectFailure(first.error, kind);
    world.state.noReviews = false;
    await expectNewRun(world);
  });

  it.each(ENDINGS)('says it again when the first call took 50 s to say that the run %s', async (_name, end, noReviews, kind) => {
    const world = newWorld();
    world.state.noReviews = noReviews;
    const posting = world.hold('startReview');
    const first = await world.start();
    // The next read of the runs is the first poll, 3 s after the POST has answered.
    const poll = world.hold('listRuns', { deaf: true });
    posting.release();
    await world.advance(3_000);
    world.runOf(NEW_RUN).end = end;
    await world.advance(47_000);
    poll.release();
    await world.finish(first);
    expect(first.endedAt).toBe(50_000);
    expectFailure(first.error, kind);
    await world.advance(1_000);
    await expectEnding(world, kind);
    world.state.noReviews = false;
    await expectNewRun(world);
  });
});

describe('runAgentOnPull while a result is delivered to another call', () => {
  /**
   * A first call that has started the run, and a second one that has also begun
   * and is held at `port` until the run is done.
   */
  async function waitingBehind(port: 'getPull' | 'listRuns', options: Parameters<typeof newWorld>[0] = {}) {
    const world = newWorld(options);
    if (port === 'getPull') {
      const first = await world.start();
      await world.advance(1_000);
      const gate = world.hold(port);
      const second = await world.start();
      return { world, first, second, gate };
    }
    // The second call waits for its turn, and its read of the runs is the one held.
    const posting = world.hold('startReview');
    const first = await world.start();
    await world.advance(1_000);
    const second = await world.start();
    const gate = world.hold(port);
    posting.release();
    await world.advance(0);
    return { world, first, second, gate };
  }

  it.each(['getPull', 'listRuns'] as const)(
    'starts nothing for a call that had begun before the delivery, held at %s',
    async (port) => {
      const { world, first, second, gate } = await waitingBehind(port);
      await world.advance(6_000);
      expect(first.value).toMatchObject({ status: 'done', runId: NEW_RUN });
      gate.release();
      await world.finish(second);
      expect(world.posts(), 'a second paid run').toHaveLength(1);
      expect(second.error).toBeUndefined();
      expect(second.value).toMatchObject({ status: 'done', runId: NEW_RUN, requestedHeadSha: HEAD });
      expect(second.value!.reuse).not.toBe('none');
      expect(second.stages).not.toContain('started');
      // A call that begins now is a new request.
      await expectNewRun(world);
    },
  );

  it('starts nothing for any of several calls that had begun before', async () => {
    const { world, first, second, gate } = await waitingBehind('getPull');
    const other = world.hold('getPull');
    const third = await world.start();
    await world.advance(6_000);
    expect(first.settled).toBe(true);
    gate.release();
    await world.finish(second);
    other.release();
    await world.finish(third);
    expect(world.posts(), 'a second paid run').toHaveLength(1);
    for (const call of [second, third]) expect(call.value).toMatchObject({ runId: NEW_RUN });
  });

  it('gives such a call the delivered failure, and starts nothing', async () => {
    const { world, first, second, gate } = await waitingBehind('getPull');
    world.runOf(NEW_RUN).end = 'failed';
    await world.advance(6_000);
    expectFailure(first.error, 'run_failed');
    gate.release();
    await world.finish(second);
    expect(world.posts(), 'a second paid run').toHaveLength(1);
    expectFailure(second.error, 'run_failed');
  });

  it('starts nothing for a call that had begun before get_findings delivered the result', async () => {
    const world = await undelivered();
    const gate = world.hold('getPull');
    const waiting = await world.start();
    await world.advance(1_000);
    const findings = await world.startFindings({ runId: NEW_RUN });
    expect(findings.value).toMatchObject({ status: 'done' });
    gate.release();
    await world.finish(waiting);
    expect(world.posts(), 'a second paid run').toHaveLength(1);
    expect(waiting.value).toMatchObject({ status: 'done', runId: NEW_RUN });
  });
});
