import { describe, it, expect, vi } from 'vitest';
import { runWithLimit } from '../src/modules/reviews/application/run-limit.js';

/** A task the test settles by hand, recording when it started. */
function gatedTasks(count: number) {
  const started: number[] = [];
  const gates = Array.from({ length: count }, () => {
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
  });
  const work = vi.fn(async (_item: number, index: number) => {
    started.push(index);
    await gates[index]!.promise;
    return index;
  });
  return { started, gates, work };
}

/** Let every queued promise callback run. */
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('runWithLimit', () => {
  it('starts at most the limit at once, in list order, and starts the next as soon as one settles', async () => {
    const { started, gates, work } = gatedTasks(6);
    const all = runWithLimit([0, 1, 2, 3, 4, 5], 4, work);
    await flush();
    // Only the first 4 tasks start, in the order of the list.
    expect(started).toEqual([0, 1, 2, 3]);

    gates[2]!.resolve();
    await flush();
    // Task 5 starts as soon as one running task settles, not after all 4.
    expect(started).toEqual([0, 1, 2, 3, 4]);

    gates[0]!.resolve();
    await flush();
    // The next waiting task follows in list order.
    expect(started).toEqual([0, 1, 2, 3, 4, 5]);

    for (const gate of gates) gate.resolve();
    // Every task settles and the results keep the list order.
    expect(await all).toEqual([0, 1, 2, 3, 4, 5].map((value) => ({ status: 'fulfilled', value })));
  });

  it('never has more than the limit in flight', async () => {
    let inFlight = 0;
    let peak = 0;
    const work = async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await flush();
      inFlight -= 1;
    };
    await runWithLimit(Array.from({ length: 10 }, (_, index) => index), 4, work);
    // At most 4 tasks run at the same time.
    expect(peak).toBe(4);
  });

  it('isolates a rejecting task and a task that throws synchronously from the others', async () => {
    const failure = new Error('provider down');
    const syncFailure = new Error('bad input');
    const work = vi.fn((item: string) => {
      if (item === 'sync') throw syncFailure;
      if (item === 'reject') return Promise.reject(failure);
      return Promise.resolve(item);
    });
    const results = await runWithLimit(['a', 'reject', 'sync', 'b'], 2, work);
    // Every task still runs when another one fails.
    expect(work).toHaveBeenCalledTimes(4);
    // Each failure is reported for its own task only.
    expect(results).toEqual([
      { status: 'fulfilled', value: 'a' },
      { status: 'rejected', reason: failure },
      { status: 'rejected', reason: syncFailure },
      { status: 'fulfilled', value: 'b' },
    ]);
  });

  it('starts every task at once when the list fits the limit exactly', async () => {
    const { started, gates, work } = gatedTasks(4);
    const all = runWithLimit([0, 1, 2, 3], 4, work);
    await flush();
    // A list as long as the limit needs no waiting.
    expect(started).toEqual([0, 1, 2, 3]);
    for (const gate of gates) gate.resolve();
    await all;
  });

  it('runs one at a time with a limit of 1', async () => {
    const { started, gates, work } = gatedTasks(2);
    const all = runWithLimit([0, 1], 1, work);
    await flush();
    // The second task waits for the first.
    expect(started).toEqual([0]);
    gates[0]!.resolve();
    await flush();
    // It starts once the first settles.
    expect(started).toEqual([0, 1]);
    gates[1]!.resolve();
    await all;
  });

  it('resolves an empty list without calling the task', async () => {
    const work = vi.fn(async () => undefined);
    // No tasks give no results.
    expect(await runWithLimit([], 4, work)).toEqual([]);
    // The task function is never called.
    expect(work).not.toHaveBeenCalled();
  });

  it.each([0, -1, 1.5, Number.NaN])('rejects a limit of %s before starting any task', async (limit) => {
    const work = vi.fn(async () => undefined);
    // A limit that is not a positive integer is a programming error.
    await expect(runWithLimit([1], limit, work)).rejects.toThrow(RangeError);
    // No task starts.
    expect(work).not.toHaveBeenCalled();
  });
});
