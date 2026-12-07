/**
 * What cancelling a call of `runAgentOnPull` does at each point of it, and what
 * its last argument `present` does, with stub ports and a clock that the test
 * drives. A cancel stops the reads and the waiting and never a POST that was
 * sent. `present` builds the reply, and only a reply that was built delivers.
 * Expected values come from plan sections 4.2 and 5 and criterion C6, and from
 * the user's decisions of 2026-12-04.
 */
import { describe, expect, it } from 'vitest';
import { Failure } from '../../src/application/failures.js';
import type { RunRecord } from '../../src/application/ports.js';
import type { ReviewRunOutcome } from '../../src/application/review-run.js';
import { expectFailure, expectNewRun, expectRecovered, undelivered } from '../support/delivery.js';
import { FOREIGN_RUN, foreignRun, HEAD, NEW_RUN, newWorld, type Pending } from '../support/shared-runs.js';

function expectAbort(call: Pending<unknown>): void {
  expect(call.error, 'the call did not end as cancelled').toBeDefined();
  expect(call.error).not.toBeInstanceOf(Failure);
  expect((call.error as Error).name).toBe('AbortError');
}

describe('runAgentOnPull cancelled before its POST', () => {
  it.each([false, true])('starts nothing when cancelled during the read of the runs (ignoring it: %s)', async (deaf) => {
    const world = newWorld();
    const read = world.hold('listRuns', { deaf });
    const call = await world.start();
    call.abort();
    read.release();
    await world.finish(call);
    expectAbort(call);
    expect(world.posts(), 'a POST for a cancelled call').toEqual([]);
    expect(call.stages).toEqual(['preparing']);
    await expectNewRun(world);
  });

  it('starts nothing when cancelled between the read of the runs and the POST', async () => {
    const world = newWorld({ foreign: [foreignRun({ endsAt: 0 })] });
    let cancel = (): void => {};
    let examined = false;
    const history = world.ports.history as { listRuns(pullId: string, signal: AbortSignal): Promise<readonly RunRecord[]> };
    const listRuns = history.listRuns;
    // The caller cancels while the answer is being looked at, so after the read has ended.
    history.listRuns = async (pullId, signal) =>
      (await listRuns(pullId, signal)).map((run) =>
        Object.defineProperty({ ...run }, 'status', {
          enumerable: true,
          get: () => {
            examined = true;
            cancel();
            return run.status;
          },
        }),
      );
    const read = world.hold('listRuns');
    const call = await world.start();
    cancel = call.abort;
    read.release();
    await world.finish(call);
    expect(examined, 'the runs were not looked at').toBe(true);
    expect(world.posts(), 'a POST for a cancelled call').toEqual([]);
    expectAbort(call);
  });
});

describe('runAgentOnPull cancelled during its POST', () => {
  /** A call whose POST was in flight when the caller cancelled, answered afterwards. */
  async function cancelledInPost(runLasts = 6_000) {
    const world = newWorld({ runLasts, waitSeconds: 10 });
    const posting = world.hold('startReview');
    const call = await world.start();
    call.abort();
    await world.advance(1_000);
    expect(call.settled, 'the call did not wait for its POST').toBe(false);
    posting.release();
    await world.finish(call);
    return { world, call };
  }

  it('lets the POST finish, ends as cancelled, and never says that a run was started', async () => {
    const { world, call } = await cancelledInPost();
    expectAbort(call);
    expect(world.posts()).toHaveLength(1);
    expect(call.stages).toEqual(['preparing']);
  });

  it('gives the result to the next call without a POST, once', async () => {
    const { world } = await cancelledInPost();
    await world.advance(10_000);
    await expectRecovered(world);
    await expectNewRun(world);
  });

  it('is joined by the next call while the run is still running', async () => {
    const { world } = await cancelledInPost(Infinity);
    const { value } = await world.ask();
    expect(world.posts(), 'a second paid run').toHaveLength(1);
    expect(value).toMatchObject({ runId: NEW_RUN, reuse: 'active', requestedHeadSha: HEAD });
  });

  it('keeps a waiting call from starting another run', async () => {
    const world = newWorld();
    const posting = world.hold('startReview');
    const first = await world.start();
    const second = await world.start();
    first.abort();
    await world.advance(0);
    expect(world.count('listRuns'), 'a call went in while the POST was in flight').toBe(1);
    posting.release();
    await world.finish(first, second);
    expect(world.posts()).toHaveLength(1);
    expect(second.value).toMatchObject({ status: 'done', runId: NEW_RUN, reuse: 'active' });
  });
});

describe('runAgentOnPull cancelled after its POST', () => {
  it.each(['listRuns', 'listReviews'] as const)('keeps the run when cancelled during %s', async (port) => {
    const world = newWorld();
    const posting = world.hold('startReview');
    const call = await world.start();
    world.hold(port);
    posting.release();
    await world.advance(6_000);
    expect(call.settled).toBe(false);
    call.abort();
    await world.finish(call);
    expectAbort(call);
    await world.advance(10_000);
    await expectRecovered(world);
    expect(world.posts()).toHaveLength(1);
  });

  it('keeps the run when cancelled between two reads', async () => {
    const world = await undelivered();
    await expectRecovered(world);
  });

  it('joins it with the next call while it is still running', async () => {
    const world = newWorld({ runLasts: Infinity, waitSeconds: 10 });
    const call = await world.start();
    call.abort();
    await world.finish(call);
    const { value } = await world.ask();
    expect(world.posts(), 'a second paid run').toHaveLength(1);
    expect(value).toMatchObject({ status: 'running', runId: NEW_RUN, reuse: 'active' });
  });

  it('says later how the run ended, when an answer that was ignored had told it', async () => {
    const world = newWorld();
    const posting = world.hold('startReview');
    const call = await world.start();
    const poll = world.hold('listRuns', { deaf: true });
    posting.release();
    await world.advance(3_000);
    world.runOf(NEW_RUN).end = 'failed';
    await world.advance(4_000);
    call.abort();
    poll.release();
    await world.finish(call);
    await world.advance(1_000);
    const { error } = await world.ask();
    expect(world.posts(), 'a second paid run').toHaveLength(1);
    expectFailure(error, 'run_failed');
  });
});

/** A `present` that records what it is given and answers `reply`. */
function presenter<T>(reply: T) {
  const given: ReviewRunOutcome[] = [];
  const present = (outcome: ReviewRunOutcome): T => {
    given.push(outcome);
    return reply;
  };
  return { given, present };
}

describe('runAgentOnPull with a present that builds the reply', () => {
  it('returns what it gives, after giving it the outcome once', async () => {
    const reply = { reply: 'of the caller' };
    const { given, present } = presenter(reply);
    const { value } = await newWorld().ask({}, present);
    expect(value).toBe(reply);
    expect(given).toHaveLength(1);
    expect(given[0]).toMatchObject({ status: 'done', runId: NEW_RUN, reuse: 'none', requestedHeadSha: HEAD });
  });

  it('gives it a running outcome too', async () => {
    const { given, present } = presenter('built');
    const { value } = await newWorld({ runLasts: Infinity, waitSeconds: 10 }).ask({}, present);
    expect(value).toBe('built');
    expect(given).toEqual([expect.objectContaining({ status: 'running', runId: NEW_RUN })]);
  });

  it('gives it a recovered outcome too, and counts the reply as the delivery', async () => {
    const world = await undelivered();
    const { given, present } = presenter('built');
    expect((await world.ask({}, present)).value).toBe('built');
    expect(given).toEqual([expect.objectContaining({ status: 'done', runId: NEW_RUN, reuse: 'recovered' })]);
    await expectNewRun(world);
  });
});

describe('runAgentOnPull with a present that throws', () => {
  const failing = (error: Error) => (): never => {
    throw error;
  };
  const BROKEN = failing(new TypeError('SECRET-message-of-a-present'));

  it.each<[string, Error]>([
    ['a TypeError', new TypeError('SECRET-message-of-a-present')],
    ['an internal failure', new Failure('internal')],
  ])('names the run that it started, for %s, and keeps its result', async (_name, error) => {
    const world = newWorld();
    const call = await world.ask({}, failing(error));
    expectFailure(call.error, 'status_unknown', NEW_RUN);
    expect(world.posts()).toHaveLength(1);
    await expectRecovered(world);
    await expectNewRun(world);
  });

  it('names a run that was still running, and gives its result later', async () => {
    const world = newWorld({ runLasts: 15_000, waitSeconds: 10 });
    expectFailure((await world.ask({}, BROKEN)).error, 'status_unknown', NEW_RUN);
    await world.advance(10_000);
    await expectRecovered(world);
  });

  it('names a run made elsewhere that it joined, and starts nothing', async () => {
    const world = newWorld({ foreign: [foreignRun()] });
    expectFailure((await world.ask({}, BROKEN)).error, 'status_unknown', FOREIGN_RUN);
    expect(world.posts()).toEqual([]);
  });

  it('names its own run that it joined, and keeps its result', async () => {
    const world = newWorld({ runLasts: 15_000, waitSeconds: 10 });
    await world.ask();
    expectFailure((await world.ask({}, BROKEN)).error, 'status_unknown', NEW_RUN);
    expect(world.posts()).toHaveLength(1);
    await expectRecovered(world);
  });

  it('names a run whose result it was giving again, and keeps it', async () => {
    const world = await undelivered();
    expectFailure((await world.ask({}, BROKEN)).error, 'status_unknown', NEW_RUN);
    expect(world.posts()).toHaveLength(1);
    await expectRecovered(world);
  });
});
