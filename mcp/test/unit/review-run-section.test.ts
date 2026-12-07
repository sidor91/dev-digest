/**
 * Calls of `runAgentOnPull` in progress at the same time in one process: one
 * critical section per pull request and agent, from the read of the runs to the
 * answer of the POST. Expected values come from plan section 4.2 (step 3),
 * criterion C5 and the user's decisions of 2026-12-04: waiting for the section
 * is part of preparation, and a waiter that gives up does not break the queue.
 */
import { describe, expect, it } from 'vitest';
import { Failure } from '../../src/application/failures.js';
import {
  AGENT,
  HEAD,
  NEW_RUN,
  newWorld,
  NEXT_RUN,
  OTHER_AGENT,
  OTHER_PULL,
  type Pending,
  PULL,
} from '../support/shared-runs.js';

const reusesOf = (calls: readonly Pending[]) =>
  calls.map((call) => (call.value as { reuse?: string } | undefined)?.reuse).sort();

describe('runAgentOnPull called again while a call is in progress', () => {
  it.each([2, 5])('makes exactly one POST for %i calls at once', async (n) => {
    const world = newWorld();
    const calls: Pending[] = [];
    for (let i = 0; i < n; i++) calls.push(await world.start());
    await world.finish(...calls);

    expect(world.posts(), 'paid runs').toEqual([[PULL, AGENT]]);
    for (const call of calls) {
      expect(call.error).toBeUndefined();
      expect(call.value).toMatchObject({ status: 'done', runId: NEW_RUN, requestedHeadSha: HEAD });
    }
    expect(reusesOf(calls)).toEqual([...Array<string>(n - 1).fill('active'), 'none']);
    // Only the call that sent the POST says that a run was started.
    for (const call of calls) {
      expect(call.stages.includes('started')).toBe((call.value as { reuse?: string }).reuse === 'none');
    }
  });

  it.each(['listRuns', 'startReview'] as const)(
    'keeps the second call out while the first is in its %s',
    async (port) => {
      const world = newWorld();
      const gate = world.hold(port);
      const first = await world.start();
      const second = await world.start();

      expect(world.count('listRuns'), 'reads of the runs').toBe(1);
      expect(world.count('startReview'), 'POSTs').toBe(port === 'startReview' ? 1 : 0);
      expect(second.settled).toBe(false);

      gate.release();
      await world.finish(first, second);
      expect(world.posts()).toHaveLength(1);
      expect(second.value).toMatchObject({ status: 'done', runId: NEW_RUN, reuse: 'active' });
    },
  );

  it('keeps one section for a pull request and agent however they are written', async () => {
    const world = newWorld();
    const posting = world.hold('startReview');
    const first = await world.start();
    const second = await world.start({ repo: 'ACME/Payments-API', agent: AGENT.toUpperCase() });
    expect(world.count('startReview')).toBe(1);

    posting.release();
    await world.finish(first, second);
    expect(world.posts()).toHaveLength(1);
    expect(second.value).toMatchObject({ runId: NEW_RUN, reuse: 'active' });
  });

  it.each<[string, { agent?: string; pr?: number }, [string, string]]>([
    ['another agent', { agent: OTHER_AGENT }, [PULL, OTHER_AGENT]],
    ['another pull request', { pr: 48 }, [OTHER_PULL, AGENT]],
  ])('does not hold back a call for %s', async (_name, over, post) => {
    const world = newWorld();
    const posting = world.hold('startReview');
    const first = await world.start();
    const second = await world.start(over);
    await world.finish(second);

    expect(first.settled).toBe(false);
    expect(second.value).toMatchObject({ status: 'done' });
    expect(world.posts()).toEqual([[PULL, AGENT], post]);
    posting.release();
    await world.finish(first);
  });

  it('leaves the section before it waits for the run', async () => {
    const world = newWorld({ runLasts: Infinity });
    const first = await world.start();
    expect(world.count('startReview')).toBe(1);
    const second = await world.start();

    // No time has passed, the first call still waits, and the second has read the runs.
    expect(first.settled).toBe(false);
    expect(world.count('listRuns')).toBe(2);
    await world.finish(first, second);
    expect(world.posts()).toHaveLength(1);
    for (const call of [first, second]) expect(call.value).toMatchObject({ status: 'running', runId: NEW_RUN });
    expect(second.value).toMatchObject({ reuse: 'active' });
  });

  it('lets the next call in when the first fails to read the runs', async () => {
    const world = newWorld();
    const reading = world.hold('listRuns');
    const first = await world.start();
    const second = await world.start();
    expect(world.count('listRuns')).toBe(1);

    reading.fail(new Failure('server_error'));
    await world.finish(first, second);
    expect(first.error).toMatchObject({ kind: 'server_error' });
    expect(second.value).toMatchObject({ status: 'done', runId: NEW_RUN, reuse: 'none' });
    expect(world.posts()).toHaveLength(1);
  });

  // The failure is certain: nothing was started, so the second call asks for itself.
  it('lets the next call in when the POST of the first certainly failed', async () => {
    const world = newWorld();
    const posting = world.hold('startReview');
    const first = await world.start();
    const second = await world.start();
    expect(world.count('startReview')).toBe(1);

    posting.fail(new Failure('unavailable'));
    await world.finish(first, second);
    expect(first.error).toMatchObject({ kind: 'unavailable' });
    expect(second.value).toMatchObject({ status: 'done', runId: NEW_RUN, reuse: 'none' });
    expect(world.count('startReview')).toBe(2);
  });
});

describe('runAgentOnPull when a waiting call gives up', () => {
  it('ends a cancelled waiter at once, with no POST, and keeps the queue', async () => {
    const world = newWorld();
    const posting = world.hold('startReview');
    const first = await world.start();
    const second = await world.start();
    const third = await world.start();

    second.abort();
    await world.advance(0);
    expect(second.settled, 'the cancelled call still waits').toBe(true);
    expect((second.error as Error).name).toBe('AbortError');
    expect(second.error).not.toBeInstanceOf(Failure);
    // The third call does not move up past the one that is still in.
    expect(third.settled).toBe(false);
    expect(world.count('listRuns')).toBe(1);
    expect(world.count('startReview')).toBe(1);

    posting.release();
    await world.finish(first, third);
    expect(first.value).toMatchObject({ runId: NEW_RUN, reuse: 'none' });
    expect(third.value).toMatchObject({ runId: NEW_RUN, reuse: 'active' });
    expect(world.posts(), 'the cancelled call added a POST').toHaveLength(1);
    // A call made now is not held up by the one that gave up. The run is done by now.
    const later = await world.ask();
    expect(later.value).toMatchObject({ status: 'done', runId: NEXT_RUN, reuse: 'none' });
    expect(world.posts()).toHaveLength(2);
  });

  it('ends a waiter at its preparation limit, with no POST, and keeps the queue', async () => {
    // A wait of 10 s gives 7.5 s to prepare. The POST may take up to 15 s.
    const world = newWorld({ waitSeconds: 10, runLasts: Infinity });
    const posting = world.hold('startReview');
    const first = await world.start();
    const second = await world.start();
    await world.advance(4_000);
    // May wait until 11.5 s.
    const third = await world.start();

    await world.advance(3_499);
    expect(second.settled).toBe(false);
    await world.advance(1);
    expect(second.settled, 'the waiter did not give up at its limit').toBe(true);
    expect(second.error).toBeInstanceOf(Failure);
    expect(second.error).toMatchObject({ kind: 'preparation_timeout', details: { beforeStart: true } });
    expect(second.endedAt).toBe(7_500);
    expect(first.settled).toBe(false);
    expect(third.settled).toBe(false);
    expect(world.count('listRuns'), 'a waiter went into the section').toBe(1);
    expect(world.count('startReview')).toBe(1);

    await world.advance(1_500);
    posting.release();
    await world.finish(first, third);
    expect(first.value).toMatchObject({ status: 'running', runId: NEW_RUN, reuse: 'none' });
    expect(third.value).toMatchObject({ status: 'running', runId: NEW_RUN, reuse: 'active' });
    const later = await world.ask();
    expect(later.value).toMatchObject({ status: 'running', runId: NEW_RUN, reuse: 'active' });
    expect(world.posts()).toHaveLength(1);
    expect(world.runs.map((run) => run.runId)).not.toContain(NEXT_RUN);
  });
});
