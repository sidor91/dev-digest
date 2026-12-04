/**
 * What later and parallel calls do after a POST with an unknown outcome whose
 * run was not to be seen. The process remembers for 30 min the head and the runs
 * there were, adopts a new run of the agent as one it started, and otherwise
 * lets a call that begins then ask again. Calls that had begun do not ask again.
 * Stub ports and a clock that the test drives. Expected values come from plan
 * sections 4.2 and 6 (E17), criterion C7 and the user's decision of 2026-12-04.
 */
import { describe, expect, it } from 'vitest';
import { Failure, type FailureKind } from '../../src/application/failures.js';
import type { RunStatus } from '../../src/application/ports.js';
import { runUuid } from '../fixtures/history.js';
import { expectFailure, MINUTE } from '../support/delivery.js';
import {
  AGENT,
  afterRanAt,
  FOREIGN_RUN,
  foreignRun,
  HEAD,
  NEW_RUN,
  newWorld,
  NEXT_HEAD,
  OTHER_AGENT,
  PULL,
  type Pending,
} from '../support/shared-runs.js';
import { afterUnseenRun, appears, inPost, LOST_RUN, lostPost, type World } from '../support/unknown-post.js';

/** The call asked for a new run of its own, which is the first that the stub starts. */
async function expectAsksAgain(world: World): Promise<void> {
  const { value, error } = await world.ask();
  expect(error).toBeUndefined();
  expect(world.count('startReview'), 'no new run was asked for').toBe(2);
  expect(value).toMatchObject({ runId: NEW_RUN, reuse: 'none' });
}

describe('runAgentOnPull after an unknown outcome, when a new run has shown up', () => {
  it('joins it while it is running, as a run of its own, with no POST', async () => {
    const world = await afterUnseenRun();
    appears(world);
    const { value, stages } = await world.ask();
    expect(world.count('startReview'), 'a second paid run').toBe(1);
    expect(value).toMatchObject({ status: 'done', runId: LOST_RUN, reuse: 'active', requestedHeadSha: HEAD });
    expect(stages).not.toContain('started');
  });

  it('gives its result when it has finished, once, with no POST', async () => {
    const world = await afterUnseenRun();
    appears(world, { endsAt: world.clock.time });
    const { value } = await world.ask();
    expect(world.count('startReview'), 'a second paid run').toBe(1);
    expect(value).toMatchObject({ status: 'done', runId: LOST_RUN, reuse: 'recovered', requestedHeadSha: HEAD });
    await world.advance(1);
    await expectAsksAgain(world);
  });

  it.each<[string, RunStatus, FailureKind]>([
    ['failed', 'failed', 'run_failed'],
    ['was cancelled', 'cancelled', 'run_cancelled'],
  ])('says once, with no POST, that it %s', async (_name, end, kind) => {
    const world = await afterUnseenRun();
    appears(world, { endsAt: world.clock.time, end });
    const { error } = await world.ask();
    expect(world.count('startReview'), 'a second paid run').toBe(1);
    expectFailure(error, kind);
    await world.advance(1);
    await expectAsksAgain(world);
  });

  it('keeps it after a call that only saw it running', async () => {
    const world = await afterUnseenRun({ waitSeconds: 10 });
    appears(world, { endsAt: world.clock.time + 15_000 });
    expect((await world.ask()).value).toMatchObject({ status: 'running', runId: LOST_RUN, reuse: 'active' });
    await world.advance(10_000);
    const { value } = await world.ask();
    expect(world.count('startReview')).toBe(1);
    expect(value).toMatchObject({ status: 'done', runId: LOST_RUN, reuse: 'recovered' });
  });

  // The new head has no date, so a run made elsewhere would be joined.
  it('does not join it on another head, asks for a new run, and keeps it for its own head', async () => {
    const world = await afterUnseenRun();
    appears(world);
    world.state.head = NEXT_HEAD;
    world.state.commits = [{ sha: NEXT_HEAD, authoredAt: null }];
    const pushed = await world.ask();
    expect(world.count('startReview'), 'no run for the new head').toBe(2);
    expect(pushed.value).toMatchObject({ runId: NEW_RUN, reuse: 'none', requestedHeadSha: NEXT_HEAD });

    world.state.head = HEAD;
    await world.advance(1_000);
    const back = await world.ask();
    expect(world.count('startReview')).toBe(2);
    expect(back.value).toMatchObject({ runId: LOST_RUN, reuse: 'recovered', requestedHeadSha: HEAD });
  });

  it('adopts it 29 minutes later', async () => {
    const world = await afterUnseenRun();
    world.clock.time += 29 * MINUTE;
    appears(world);
    const { value } = await world.ask();
    expect(value).toMatchObject({ runId: LOST_RUN, reuse: 'active', requestedHeadSha: HEAD });
    expect(world.count('startReview')).toBe(1);
  });

  it('takes it for a run made elsewhere 31 minutes later', async () => {
    const world = await afterUnseenRun();
    world.clock.time += 31 * MINUTE;
    appears(world);
    const { value } = await world.ask();
    expect(value).toMatchObject({ runId: LOST_RUN, reuse: 'active', requestedHeadSha: null });
    expect(world.count('startReview')).toBe(1);
  });

  it('adopts it also when the read after the POST had failed', async () => {
    const world = newWorld();
    await lostPost(world, () => (world.state.broken.listRuns = new Failure('server_error')));
    delete world.state.broken.listRuns;
    await world.advance(1_000);
    appears(world);
    const { value } = await world.ask();
    expect(world.count('startReview'), 'a second paid run').toBe(1);
    expect(value).toMatchObject({ runId: LOST_RUN, reuse: 'active', requestedHeadSha: HEAD });
  });

  it('does not take for it a run that was there before the lost POST', async () => {
    const world = newWorld({
      foreign: [foreignRun({ endsAt: Infinity })],
      commits: [{ sha: HEAD, authoredAt: afterRanAt(3_600_000) }],
    });
    await lostPost(world);
    await world.advance(1_000);
    await expectAsksAgain(world);
  });

  it('remembers the head and the runs of the latest unknown outcome', async () => {
    const world = await afterUnseenRun({ waitSeconds: 10 });
    world.state.head = NEXT_HEAD;
    world.state.commits = [{ sha: NEXT_HEAD, authoredAt: null }];
    const second = await lostPost(world);
    expectFailure(second.error, 'start_unknown');
    await world.advance(1_000);
    appears(world, { endsAt: Infinity });
    const { value } = await world.ask();
    expect(world.count('startReview')).toBe(2);
    expect(value).toMatchObject({ runId: LOST_RUN, reuse: 'active', requestedHeadSha: NEXT_HEAD });
  });
});

describe('runAgentOnPull after an unknown outcome, when no new run has shown up', () => {
  it('lets a later call ask for a run as usual', async () => {
    const world = await afterUnseenRun();
    await expectAsksAgain(world);
  });

  it('counts a call that begins at the very time of the failure as a later one', async () => {
    const world = newWorld();
    await lostPost(world);
    await expectAsksAgain(world);
  });

  it('lets it ask although a run of another agent has shown up', async () => {
    const world = await afterUnseenRun();
    appears(world, { agentId: OTHER_AGENT });
    await expectAsksAgain(world);
  });

  it('forgets the outcome with that POST, so a run made later is one made elsewhere', async () => {
    const world = await afterUnseenRun();
    await expectAsksAgain(world);
    // Deleted in DevDigest, so that it is not a new run of its own beside the next one.
    world.runOf(NEW_RUN).end = 'gone';
    await world.advance(1_000);
    appears(world, { runId: FOREIGN_RUN });
    const { value } = await world.ask();
    expect(world.count('startReview')).toBe(2);
    expect(value).toMatchObject({ runId: FOREIGN_RUN, reuse: 'active', requestedHeadSha: null });
  });
});

describe('runAgentOnPull for calls that had begun before the outcome of a POST was found unknown', () => {
  /** A call in its POST and `n` calls waiting behind it for their turn. */
  async function withWaiters(n = 1, options: Parameters<typeof newWorld>[0] = {}) {
    const world = newWorld(options);
    const posting = await inPost(world);
    const waiters: Pending[] = [];
    for (let i = 0; i < n; i++) waiters.push(await world.start());
    // They began strictly before the failure.
    await world.advance(1_000);
    return { world, ...posting, waiters };
  }

  const expectUnknown = (calls: readonly Pending[]): void => {
    for (const one of calls) {
      expectFailure(one.error, 'start_unknown');
      expect((one.error as Failure).details?.beforeStart).toBeFalsy();
    }
  };

  it.each([1, 3])('gives start_unknown, with no POST, to the %i waiting behind it', async (n) => {
    const { world, call, lose, waiters } = await withWaiters(n);
    lose();
    await world.finish(call, ...waiters);
    expect(world.count('startReview'), 'a second POST').toBe(1);
    expectUnknown([call, ...waiters]);
    await world.advance(1);
    await expectAsksAgain(world);
  });

  it('gives the same to one that was still preparing', async () => {
    const world = newWorld();
    const { call, lose } = await inPost(world);
    const preparing = world.hold('getPull');
    const second = await world.start();
    await world.advance(1_000);
    lose();
    await world.finish(call);
    preparing.release();
    await world.finish(second);
    expect(world.count('startReview'), 'a second POST').toBe(1);
    expectUnknown([second]);
  });

  it('sends no POST for a waiting call while the runs are being read after the lost one', async () => {
    const { world, call, lose, waiters } = await withWaiters();
    const read = world.hold('listRuns');
    lose();
    await world.advance(5_000);
    expect(call.settled).toBe(false);
    expect(waiters[0]!.settled).toBe(false);
    expect(world.count('startReview'), 'a second POST').toBe(1);
    read.release();
    await world.finish(call, ...waiters);
    expect(world.count('startReview')).toBe(1);
    expectUnknown(waiters);
  });

  it('gives it to them also when that read failed', async () => {
    const { world, call, lose, waiters } = await withWaiters();
    const read = world.hold('listRuns');
    lose();
    await world.advance(0);
    read.fail(new Failure('server_error'));
    await world.finish(call, ...waiters);
    expect(world.count('startReview'), 'a second POST').toBe(1);
    expectUnknown(waiters);
  });

  it('gives it to them also when the first caller had cancelled', async () => {
    const { world, call, lose, waiters } = await withWaiters();
    call.abort();
    lose();
    await world.finish(call, ...waiters);
    expect(world.count('startReview'), 'a second POST').toBe(1);
    expectUnknown(waiters);
  });

  it('lets them join the run that was found, as one of this process', async () => {
    const { world, call, lose, waiters } = await withWaiters();
    appears(world);
    lose();
    await world.finish(call, ...waiters);
    expect(world.count('startReview')).toBe(1);
    expect(call.value).toMatchObject({ runId: LOST_RUN, reuse: 'none' });
    expect(waiters[0]!.value).toMatchObject({ runId: LOST_RUN, reuse: 'active', requestedHeadSha: HEAD });
    expect(waiters[0]!.stages).not.toContain('started');
  });

  it('adopts a run that shows up before such a call looks', async () => {
    const world = newWorld();
    const { call, lose } = await inPost(world);
    const preparing = world.hold('getPull');
    const second = await world.start();
    await world.advance(1_000);
    lose();
    await world.finish(call);
    appears(world);
    preparing.release();
    await world.finish(second);
    expect(world.count('startReview')).toBe(1);
    expect(second.value).toMatchObject({ runId: LOST_RUN, reuse: 'active', requestedHeadSha: HEAD });
  });

  it('does not hold it against a call for another agent', async () => {
    const world = newWorld();
    const { call, lose } = await inPost(world);
    const preparing = world.hold('getPull');
    const other = await world.start({ agent: OTHER_AGENT });
    await world.advance(1_000);
    lose();
    await world.finish(call);
    preparing.release();
    await world.finish(other);
    expect(world.posts()).toEqual([
      [PULL, AGENT],
      [PULL, OTHER_AGENT],
    ]);
    expect(other.value).toMatchObject({ runId: NEW_RUN, reuse: 'none' });
  });
});

describe('runAgentOnPull for a lost run that get_findings has already answered with', () => {
  /** The lost run has shown up, ended this way, and no run call has seen it yet. */
  async function shownUp(end: RunStatus = 'done', options: Parameters<typeof newWorld>[0] = {}) {
    const world = await afterUnseenRun(options);
    appears(world, { endsAt: world.clock.time, end });
    return world;
  }

  /** Nothing is left of the unknown outcome: a call asks for a run, and a run made later is foreign. */
  async function expectNothingLeft(world: World): Promise<void> {
    await world.advance(1);
    await expectAsksAgain(world);
    // Deleted in DevDigest, so that it is not a new run of its own beside the next one.
    world.runOf(NEW_RUN).end = 'gone';
    await world.advance(1_000);
    appears(world, { runId: FOREIGN_RUN });
    const { value } = await world.ask();
    expect(value).toMatchObject({ runId: FOREIGN_RUN, reuse: 'active', requestedHeadSha: null });
  }

  it.each<[string, { runId?: string }]>([
    ['asked by its run_id', { runId: LOST_RUN }],
    ['asked for the latest', {}],
  ])('asks for a new run after a certain delivery of the review, %s', async (_name, request) => {
    const world = await shownUp();
    expect((await world.read(request)).value).toMatchObject({ status: 'done', review: { runId: LOST_RUN } });
    await expectNothingLeft(world);
  });

  it.each<[string, RunStatus, boolean, FailureKind]>([
    ['failed', 'failed', false, 'run_failed'],
    ['was cancelled', 'cancelled', false, 'run_cancelled'],
    ['lost its review', 'done', true, 'review_deleted'],
  ])('asks for a new run after a certain answer that it %s', async (_name, end, noReviews, kind) => {
    const world = await shownUp(end);
    world.state.noReviews = noReviews;
    expectFailure((await world.read({ runId: LOST_RUN })).error, kind);
    world.state.noReviews = false;
    await expectNothingLeft(world);
  });

  async function expectAdoptedAsRecovered(world: World): Promise<void> {
    await world.advance(1);
    const { value } = await world.ask();
    expect(world.count('startReview'), 'a second paid run').toBe(1);
    expect(value).toMatchObject({ status: 'done', runId: LOST_RUN, reuse: 'recovered', requestedHeadSha: HEAD });
  }

  it('adopts it after a delivery that took 50 s', async () => {
    const world = await shownUp();
    const reviews = world.hold('listReviews');
    const read = await world.startFindings({ runId: LOST_RUN });
    await world.advance(50_000);
    reviews.release();
    await world.finish(read);
    expect(read.value).toMatchObject({ status: 'done' });
    await expectAdoptedAsRecovered(world);
  });

  it('adopts it after a get_findings call that the caller cancelled', async () => {
    const world = await shownUp();
    world.hold('listReviews');
    const read = await world.startFindings({ runId: LOST_RUN });
    read.abort();
    await world.finish(read);
    await expectAdoptedAsRecovered(world);
  });

  it('adopts it after get_findings only answered that it was running', async () => {
    const world = await afterUnseenRun({ waitSeconds: 10 });
    appears(world, { endsAt: world.clock.time + 15_000 });
    expect((await world.read({ runId: LOST_RUN })).value).toMatchObject({ status: 'running' });
    await world.advance(10_000);
    await expectAdoptedAsRecovered(world);
  });

  // Plan 4.2: once get_findings has delivered the earliest new run, nothing of the unknown POST is
  // remembered. A new run beside it or after it was made elsewhere.
  const OTHER = runUuid(201);

  /** Another new run of the agent, which began after the lost one. By default it is done. */
  const another = (world: World, endsAt = world.clock.time): void =>
    appears(world, { runId: OTHER, startedAt: afterRanAt(world.clock.time + 500), endsAt });

  /** The earliest new run is delivered, with the other one there before or showing up after. */
  async function earliestDelivered(when: 'before' | 'after', lasts: number) {
    const world = await shownUp('done', { waitSeconds: 10 });
    if (when === 'before') another(world, world.clock.time + lasts);
    expect((await world.read({ runId: LOST_RUN })).value).toMatchObject({ status: 'done' });
    await world.advance(1_000);
    if (when === 'after') another(world, world.clock.time + lasts);
    return world;
  }

  it.each(['before', 'after'] as const)(
    'asks for a new run, not reusing another finished one that showed up %s that delivery',
    async (when) => {
      const world = await earliestDelivered(when, 0);
      await world.advance(1);
      const { value } = await world.ask();
      expect(world.count('startReview'), 'the other run was taken for the lost one').toBe(2);
      expect(value).toMatchObject({ runId: NEW_RUN, reuse: 'none' });
    },
  );

  it.each(['before', 'after'] as const)(
    'joins another running one that showed up %s that delivery as made elsewhere, and forgets all',
    async (when) => {
      const world = await earliestDelivered(when, 20_000);
      const joined = await world.ask();
      expect(world.count('startReview'), 'a second paid run').toBe(1);
      expect(joined.value).toMatchObject({ runId: OTHER, reuse: 'active', requestedHeadSha: null });

      // It is done now, and was never this process's to give again.
      await world.advance(30_000);
      const next = await world.ask();
      expect(world.count('startReview'), 'the other run was given again').toBe(2);
      expect(next.value).toMatchObject({ runId: NEW_RUN, reuse: 'none' });
    },
  );

  it.each<[string, number, string]>([
    ['finished', 0, 'recovered'],
    ['running', 15_000, 'active'],
  ])('keeps the memory when it delivers a later new run: the earliest, %s, is adopted', async (_state, lasts, reuse) => {
    const world = await afterUnseenRun({ waitSeconds: 10 });
    appears(world, { endsAt: world.clock.time + lasts });
    another(world);
    expect((await world.read({ runId: OTHER })).value).toMatchObject({ status: 'done' });
    await world.advance(1);
    const { value } = await world.ask();
    expect(world.count('startReview'), 'a second paid run').toBe(1);
    expect(value).toMatchObject({ runId: LOST_RUN, reuse, requestedHeadSha: HEAD });
  });

  it('gives a call begun before the delivery that run, not the other, and a later call nothing', async () => {
    const world = await shownUp();
    another(world);
    const preparing = world.hold('getPull');
    const waiting = await world.start();
    await world.advance(1_000);
    expect((await world.startFindings({ runId: LOST_RUN })).value).toMatchObject({ status: 'done' });
    preparing.release();
    await world.finish(waiting);
    expect(world.count('startReview'), 'a second paid run').toBe(1);
    expect(waiting.value).toMatchObject({ status: 'done', runId: LOST_RUN });

    await world.advance(1);
    const later = await world.ask();
    expect(world.count('startReview'), 'the other run was given again').toBe(2);
    expect(later.value).toMatchObject({ runId: NEW_RUN, reuse: 'none' });
  });

  // The later call forgets the memory first. The earlier one must not pay because of that.
  it.each(['starts its run', 'certainly fails'] as const)(
    'sends no POST for a call begun before the delivery when a later call, which %s, looked first',
    async (how) => {
      const world = await shownUp();
      const preparing = world.hold('getPull');
      const earlier = await world.start();
      await world.advance(1_000);
      expect((await world.startFindings({ runId: LOST_RUN })).value).toMatchObject({ status: 'done' });
      await world.advance(1_000);
      const posting = world.hold('startReview');
      const later = await world.start();
      expect(world.count('startReview'), 'the later call did not ask').toBe(2);
      if (how === 'certainly fails') posting.fail(new Failure('unavailable'));
      else posting.release();
      await world.finish(later);

      preparing.release();
      await world.finish(earlier);
      expect(world.count('startReview'), 'a POST for the earlier call').toBe(2);
      expect(earlier.error).toBeUndefined();
      const own = how === 'certainly fails' ? [LOST_RUN] : [LOST_RUN, NEW_RUN];
      expect(own).toContain(earlier.value!.runId);
    },
  );

  it('sends no POST for a call that had begun before that delivery', async () => {
    const world = await shownUp();
    const preparing = world.hold('getPull');
    const waiting = await world.start();
    await world.advance(1_000);
    expect((await world.startFindings({ runId: LOST_RUN })).value).toMatchObject({ status: 'done' });
    preparing.release();
    await world.finish(waiting);
    expect(world.count('startReview'), 'a second paid run').toBe(1);
    expect(waiting.value).toMatchObject({ status: 'done', runId: LOST_RUN });
  });
});

describe('runAgentOnPull for a call that begins while the runs are read after a lost POST', () => {
  /** The POST is lost and the read that follows it is held. */
  async function reading() {
    const world = newWorld();
    const { call, lose } = await inPost(world);
    const read = world.hold('listRuns');
    lose();
    await world.advance(1_000);
    expect(world.count('listRuns'), 'the runs are not being read after the POST').toBe(2);
    expect(call.settled).toBe(false);
    return { world, call, read };
  }

  it.each(['answers', 'fails'] as const)('gives it start_unknown, with no POST, when that read %s', async (how) => {
    const { world, call, read } = await reading();
    const during = await world.start();
    await world.advance(1_000);
    if (how === 'answers') read.release();
    else read.fail(new Failure('server_error'));
    await world.finish(call, during);
    expect(world.count('startReview'), 'a second POST').toBe(1);
    expectFailure(during.error, 'start_unknown');
    await world.advance(1);
    await expectAsksAgain(world);
  });

  it('gives it the same when it looks only after that read has ended', async () => {
    const { world, call, read } = await reading();
    const preparing = world.hold('getPull');
    const during = await world.start();
    await world.advance(1_000);
    read.release();
    await world.finish(call);
    await world.advance(1_000);
    preparing.release();
    await world.finish(during);
    expect(world.count('startReview'), 'a second POST').toBe(1);
    expectFailure(during.error, 'start_unknown');
  });
});

describe('runAgentOnPull for a parallel call on a head pushed meanwhile', () => {
  it.each(['its turn', 'the pull request'] as const)(
    'gives start_unknown, with no POST, to one held at %s',
    async (at) => {
      const world = newWorld();
      const { call, lose } = await inPost(world);
      const preparing = at === 'the pull request' ? world.hold('getPull') : undefined;
      // Held at its turn, it has read the pull request already, so the push comes first.
      if (!preparing) world.state.head = NEXT_HEAD;
      const parallel = await world.start();
      await world.advance(1_000);
      lose();
      await world.finish(call);
      world.state.head = NEXT_HEAD;
      preparing?.release();
      await world.finish(parallel);
      expect(world.count('startReview'), 'a second POST').toBe(1);
      expectFailure(parallel.error, 'start_unknown');
    },
  );
});

describe('runAgentOnPull when the POST after an unknown outcome certainly fails', () => {
  it.each<[string, Failure]>([
    ['unavailable', new Failure('unavailable')],
    ['rate_limited', new Failure('rate_limited', { retryAfterSeconds: 7 })],
    ['pull_not_found', new Failure('pull_not_found')],
    ['forbidden_host', new Failure('forbidden_host')],
    ['incompatible', new Failure('incompatible')],
    ['internal', new Failure('internal')],
  ])('keeps the memory after %s, and adopts the lost run later', async (_name, failure) => {
    const world = await afterUnseenRun();
    const posting = world.hold('startReview');
    const second = await world.start();
    posting.fail(failure);
    await world.finish(second);
    expect(second.error).toBe(failure);

    await world.advance(1_000);
    appears(world, { endsAt: world.clock.time });
    const { value } = await world.ask();
    expect(world.count('startReview'), 'a paid run beside the lost one').toBe(2);
    expect(value).toMatchObject({ runId: LOST_RUN, reuse: 'recovered', requestedHeadSha: HEAD });
  });
});

describe('runAgentOnPull when several new runs have shown up since an unknown outcome', () => {
  const LATER = runUuid(201);

  // Both orders, so that the place in the list cannot decide it.
  it.each(
    ['first', 'last'].flatMap((place) =>
      ([['finished', 0, 'recovered'], ['running', 6_000, 'active']] as const).map(
        ([state, lasts, reuse]) => [state, place, lasts, reuse] as const,
      ),
    ),
  )('adopts the earliest of %s ones, also when it is listed %s', async (_state, place, lasts, reuse) => {
    const world = await afterUnseenRun();
    const now = world.clock.time;
    const earliest = { startedAt: afterRanAt(now), endsAt: now + lasts };
    const later = { runId: LATER, startedAt: afterRanAt(now + 500), endsAt: now + lasts };
    for (const over of place === 'first' ? [later, earliest] : [earliest, later]) appears(world, over);
    const { value } = await world.ask();
    expect(world.count('startReview'), 'a second paid run').toBe(1);
    expect(value).toMatchObject({ runId: LOST_RUN, reuse, requestedHeadSha: HEAD });
  });
});
