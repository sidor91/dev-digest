/**
 * What the call that sent a POST does when the outcome of that POST is unknown:
 * it never sends another, reads the runs once, and follows a new run of its
 * agent if there is one. Stub ports and a clock that the test drives. Expected
 * values come from plan sections 4.2 and 6 (E17), criterion C7 and the user's
 * decisions of 2026-12-04. What later and parallel calls do is in
 * review-run-unknown-memory.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { Failure, type FailureKind } from '../../src/application/failures.js';
import { runUuid } from '../fixtures/history.js';
import { reviewRecord } from '../fixtures/reads.js';
import { expectFailure } from '../support/delivery.js';
import {
  AGENT,
  afterRanAt,
  FOREIGN_RUN,
  foreignRun,
  HEAD,
  NEW_RUN,
  newWorld,
  OTHER_AGENT,
  PULL,
  type Pending,
} from '../support/shared-runs.js';
import { appears, inPost, LOST_RUN, lostPost, type World } from '../support/unknown-post.js';

/** One POST, and one read of the runs before it and one after it. */
function expectOneComparison(world: World): void {
  expect(world.count('startReview'), 'POSTs').toBe(1);
  expect(world.count('listRuns'), 'reads of the runs').toBe(2);
}

/** The call could not tell whether a run was started. */
function expectStartUnknown(call: Pending): void {
  expectFailure(call.error, 'start_unknown');
  expect((call.error as Failure).details?.beforeStart).toBeFalsy();
  expect((call.error as Failure).details?.runId).toBeUndefined();
}

function expectAbort(call: Pending<unknown>): void {
  expect(call.error, 'the call did not end as cancelled').toBeDefined();
  expect(call.error).not.toBeInstanceOf(Failure);
  expect((call.error as Error).name).toBe('AbortError');
}

describe('runAgentOnPull when its POST may have started a run that is there', () => {
  it('follows that run to its result as the one it started, with one POST', async () => {
    const world = newWorld();
    const call = await lostPost(world, () => appears(world));
    expect(call.error).toBeUndefined();
    expect(call.value).toStrictEqual({
      status: 'done',
      runId: LOST_RUN,
      reuse: 'none',
      requestedHeadSha: HEAD,
      review: { ...reviewRecord, runId: LOST_RUN, agentId: AGENT, agentName: 'Name on the review' },
      agentName: 'Name on the review',
      blockers: 2,
    });
    expect(call.stages).toEqual(['preparing', 'started']);
    expect(world.count('startReview'), 'POSTs').toBe(1);
  });

  it('gives running when the wait runs out on it', async () => {
    const world = newWorld({ waitSeconds: 20 });
    const call = await lostPost(world, () => appears(world, { endsAt: Infinity }));
    expect(call.value).toMatchObject({ status: 'running', runId: LOST_RUN, reuse: 'none', requestedHeadSha: HEAD });
    expect(call.stages).toContain('started');
    expect(world.count('startReview')).toBe(1);
  });

  it('takes one that has already finished', async () => {
    const world = newWorld();
    const call = await lostPost(world, () => appears(world, { endsAt: 0 }));
    expect(call.value).toMatchObject({ status: 'done', runId: LOST_RUN, reuse: 'none' });
  });

  it('says how it ended when it has failed', async () => {
    const world = newWorld();
    const call = await lostPost(world, () => appears(world, { endsAt: 0, end: 'failed' }));
    expectFailure(call.error, 'run_failed');
    expect(world.count('startReview')).toBe(1);
  });

  it('names it when it cannot be read afterwards', async () => {
    const world = newWorld();
    const { call, lose } = await inPost(world);
    appears(world);
    lose();
    await world.advance(0);
    world.state.broken.listRuns = new Failure('incompatible');
    await world.finish(call);
    expectFailure(call.error, 'status_unknown', LOST_RUN);
    expect(world.count('startReview')).toBe(1);
  });

  // Both orders, so that the place in the list cannot decide it.
  it.each(['first', 'last'])('takes the earliest of several new ones, also when it is listed %s', async (place) => {
    const world = newWorld();
    const later = runUuid(201);
    const call = await lostPost(world, () => {
      const earliest = { startedAt: afterRanAt(1_000) };
      const other = { runId: later, startedAt: afterRanAt(2_000) };
      for (const over of place === 'first' ? [other, earliest] : [earliest, other]) appears(world, over);
    });
    expect(call.value).toMatchObject({ runId: LOST_RUN, reuse: 'none' });
  });

  it('never takes a run of another agent or of none, also an earlier one', async () => {
    const world = newWorld();
    const call = await lostPost(world, () => {
      appears(world, { startedAt: afterRanAt(2_000) });
      appears(world, { runId: runUuid(201), agentId: OTHER_AGENT, startedAt: afterRanAt(500) });
      appears(world, { runId: runUuid(202), agentId: null, startedAt: afterRanAt(600) });
    });
    expect(call.value).toMatchObject({ runId: LOST_RUN });
  });
});

describe('runAgentOnPull when its POST may have started a run that is not to be seen', () => {
  it('fails with start_unknown after one POST and one read, at once', async () => {
    const world = newWorld();
    const call = await lostPost(world);
    expectStartUnknown(call);
    expectOneComparison(world);
    expect(call.endedAt).toBe(0);
    expect(call.stages).toEqual(['preparing']);
  });

  it.each<[string, (world: World) => void]>([
    ['a new run of another agent', (world) => appears(world, { agentId: OTHER_AGENT })],
    ['a new run of no agent', (world) => appears(world, { agentId: null })],
  ])('does not take %s', async (_name, meanwhile) => {
    const world = newWorld();
    const call = await lostPost(world, () => meanwhile(world));
    expectStartUnknown(call);
    expectOneComparison(world);
  });

  it.each<[string, Parameters<typeof newWorld>[0]]>([
    ['a finished run of this agent', { foreign: [foreignRun({ endsAt: 0 })] }],
    [
      'an active run of this agent that was proven stale',
      {
        foreign: [foreignRun({ endsAt: Infinity })],
        commits: [{ sha: HEAD, authoredAt: afterRanAt(3_600_000) }],
      },
    ],
  ])('does not take %s that was there before the POST', async (_name, options) => {
    const world = newWorld(options);
    const call = await lostPost(world);
    expectStartUnknown(call);
    expectOneComparison(world);
  });

  it.each<[string, Error]>([
    ['unavailable', new Failure('unavailable')],
    ['server_error', new Failure('server_error')],
    ['incompatible', new Failure('incompatible')],
    ['rate_limited', new Failure('rate_limited', { retryAfterSeconds: 7 })],
    ['a TypeError', new TypeError('SECRET-message-of-a-port')],
  ])('still says start_unknown when the read after the POST fails with %s, and reads once', async (_name, error) => {
    const world = newWorld();
    const call = await lostPost(world, () => (world.state.broken.listRuns = error));
    expectStartUnknown(call);
    expectOneComparison(world);
  });

  // The ceiling of a call is its wait plus 10 s, from its entry.
  it.each<[number, number, number]>([
    [100, 0, 110_000],
    [10, 14_000, 20_000],
  ])('with a wait of %i s and a POST lost after %i ms gives up that read at %i ms', async (waitSeconds, post, end) => {
    const world = newWorld({ waitSeconds });
    const { call, lose } = await inPost(world);
    world.hold('listRuns');
    await world.advance(post);
    lose();
    await world.advance(end - post - 1);
    expect(call.settled, 'gave up before the ceiling').toBe(false);
    await world.advance(1);
    expect(call.settled, 'still reading after the ceiling').toBe(true);
    expectStartUnknown(call);
    expectOneComparison(world);
    expect(world.calls.at(-1)!.signal.aborted, 'the read was not stopped').toBe(true);
  });
});

describe('runAgentOnPull cancelled while the outcome of its POST is open', () => {
  /** The caller cancels while the POST is in flight, and the answer of the POST is lost. */
  async function cancelledInPost(world: World, meanwhile: () => void) {
    const { call, lose } = await inPost(world);
    call.abort();
    meanwhile();
    lose();
    await world.finish(call);
    return call;
  }

  it('still reads the runs, records the one it finds, and ends as cancelled', async () => {
    const world = newWorld();
    const call = await cancelledInPost(world, () => appears(world));
    expectAbort(call);
    expectOneComparison(world);
    expect(call.stages).toEqual(['preparing']);
    await world.advance(10_000);
    const next = await world.ask();
    expect(world.posts(), 'a second paid run').toHaveLength(1);
    expect(next.value).toMatchObject({ status: 'done', runId: LOST_RUN, reuse: 'recovered', requestedHeadSha: HEAD });
  });

  it('does not let a cancel stop that read once it has begun', async () => {
    const world = newWorld();
    const { call, lose } = await inPost(world);
    appears(world);
    const read = world.hold('listRuns');
    lose();
    await world.advance(0);
    call.abort();
    await world.advance(0);
    expect(call.settled, 'the cancel ended the read').toBe(false);
    expect(world.calls.at(-1)!.signal.aborted).toBe(false);
    read.release();
    await world.finish(call);
    expectAbort(call);
    await world.advance(10_000);
    const next = await world.ask();
    expect(world.posts()).toHaveLength(1);
    expect(next.value).toMatchObject({ runId: LOST_RUN, reuse: 'recovered' });
  });

  it('remembers the unknown outcome when it finds nothing, and ends as cancelled', async () => {
    const world = newWorld();
    const call = await cancelledInPost(world, () => {});
    expectAbort(call);
    expectOneComparison(world);
    await world.advance(1_000);
    appears(world, { endsAt: world.clock.time });
    const next = await world.ask();
    expect(world.posts(), 'a second paid run').toHaveLength(1);
    expect(next.value).toMatchObject({ runId: LOST_RUN, reuse: 'recovered' });
  });
});

describe('runAgentOnPull and the run it found after an unknown outcome', () => {
  async function found(world: World, over: Parameters<typeof appears>[1] = {}) {
    const call = await lostPost(world, () => appears(world, over));
    expect(call.value).toMatchObject({ runId: LOST_RUN, reuse: 'none' });
    return call;
  }

  /** The stub names the runs of successful POSTs from `NEW_RUN` on, and none has succeeded yet. */
  async function expectFirstStubRun(world: World): Promise<void> {
    await world.advance(1);
    const { value } = await world.ask();
    expect(world.count('startReview'), 'no new run was asked for').toBe(2);
    expect(value).toMatchObject({ runId: NEW_RUN, reuse: 'none' });
  }

  it('counts a quick answer as its delivery', async () => {
    const world = newWorld();
    await found(world);
    await expectFirstStubRun(world);
  });

  it('gives its result again after a call of 50 s', async () => {
    const world = newWorld();
    const { call, lose } = await inPost(world);
    appears(world);
    const reviews = world.hold('listReviews');
    lose();
    await world.advance(50_000);
    reviews.release();
    await world.finish(call);
    expect(call.value).toMatchObject({ runId: LOST_RUN });
    await world.advance(1);
    const next = await world.ask();
    expect(world.count('startReview')).toBe(1);
    expect(next.value).toMatchObject({ runId: LOST_RUN, reuse: 'recovered' });
  });

  it('joins it as its own while it is still running', async () => {
    const world = newWorld({ waitSeconds: 10 });
    await found(world, { endsAt: Infinity });
    const next = await world.ask();
    expect(world.count('startReview'), 'a second paid run').toBe(1);
    expect(next.value).toMatchObject({ status: 'running', runId: LOST_RUN, reuse: 'active' });
    expect((next.value as { requestedHeadSha?: unknown }).requestedHeadSha, 'taken for a foreign run').not.toBeNull();
  });

  it('gives its result once when the caller of that call had cancelled', async () => {
    const world = newWorld();
    const { call, lose } = await inPost(world);
    appears(world);
    call.abort();
    lose();
    await world.finish(call);
    await world.advance(10_000);
    expect((await world.ask()).value).toMatchObject({ runId: LOST_RUN, reuse: 'recovered' });
    await expectFirstStubRun(world);
  });

  it('lets get_findings deliver it', async () => {
    const world = newWorld({ waitSeconds: 10 });
    await found(world, { endsAt: 15_000 });
    await world.advance(10_000);
    expect((await world.read({ runId: LOST_RUN })).value).toMatchObject({ status: 'done' });
    await expectFirstStubRun(world);
  });
});

/** The failures with which the client knows that no run was started. */
const CERTAIN: [FailureKind, Failure][] = [
  ['unavailable', new Failure('unavailable')],
  ['rate_limited', new Failure('rate_limited', { retryAfterSeconds: 7 })],
  ['pull_not_found', new Failure('pull_not_found')],
  ['forbidden_host', new Failure('forbidden_host')],
  ['incompatible', new Failure('incompatible')],
  ['internal', new Failure('internal')],
];

describe('runAgentOnPull when its POST certainly started nothing', () => {
  it.each(CERTAIN)('passes %s on unchanged, with no read after the POST and nothing remembered', async (_kind, failure) => {
    const world = newWorld();
    const posting = world.hold('startReview');
    const call = await world.start();
    posting.fail(failure);
    await world.finish(call);
    expect(call.error).toBe(failure);
    expectNoComparison(world);

    // A run that shows up now was made elsewhere, so no head is claimed for it.
    await world.advance(1_000);
    world.runs.unshift(foreignRun({ startedAt: afterRanAt(world.clock.time), endsAt: world.clock.time + 6_000 }));
    const next = await world.ask();
    expect(world.count('startReview')).toBe(1);
    expect(next.value).toMatchObject({ runId: FOREIGN_RUN, reuse: 'active', requestedHeadSha: null });
  });

  function expectNoComparison(world: World): void {
    expect(world.count('startReview')).toBe(1);
    expect(world.count('listRuns'), 'the runs were read after the POST').toBe(1);
    expect(world.calls.at(-1)).toMatchObject({ port: 'startReview', args: [PULL, AGENT] });
  }
});
