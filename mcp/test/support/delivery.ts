/**
 * Steps shared by the tests about which results are given again, over the world
 * of shared-runs.ts. "Delivered" and "not delivered" show only in what the next
 * call does, so that is how they are asserted.
 */
import { expect } from 'vitest';
import { Failure, type FailureKind } from '../../src/application/failures.js';
import { runUuid } from '../fixtures/history.js';
import { NEW_RUN, newWorld, type WorldOptions } from './shared-runs.js';

export const MINUTE = 60_000;

type World = ReturnType<typeof newWorld>;

export function expectFailure(error: unknown, kind: FailureKind, runId?: string): void {
  expect(error, 'the call did not fail').toBeInstanceOf(Failure);
  expect((error as Failure).kind).toBe(kind);
  if (runId !== undefined) {
    expect((error as Failure).details).toMatchObject({ runId });
    expect((error as Failure).details?.beforeStart).toBeFalsy();
  }
}

/**
 * A call that ends exactly `ms` after it began, because its read of the reviews
 * takes that long. For at most the ceiling of the world's wait.
 */
export async function endedCallAt(world: World, ms: number) {
  const from = world.clock.time;
  const reviews = world.hold('listReviews');
  const call = await world.start();
  await world.advance(ms);
  reviews.release();
  await world.finish(call);
  expect(call.endedAt! - from, 'how long the call took').toBe(ms);
  return call;
}

/**
 * A process that has started `NEW_RUN` for a caller that cancelled while waiting,
 * and 10 s have passed, so the run is done and nobody has its result.
 */
export async function undelivered(options: WorldOptions = {}): Promise<World> {
  const world = newWorld(options);
  const call = await world.start();
  expect(world.posts()).toHaveLength(1);
  call.abort();
  await world.finish(call);
  await world.advance(10_000);
  return world;
}

/** The next call starts a run: nothing is left to give again. */
export async function expectNewRun(world: World): Promise<void> {
  await world.advance(1);
  const before = world.posts().length;
  const { value, error } = await world.ask();
  expect(error).toBeUndefined();
  expect(world.posts(), 'no new run was started').toHaveLength(before + 1);
  expect(value).toMatchObject({ runId: runUuid(100 + before), reuse: 'none' });
}

/** The next call gives the result of `NEW_RUN` again, and starts nothing. */
export async function expectRecovered(world: World): Promise<void> {
  await world.advance(1);
  const before = world.posts().length;
  const { value, error } = await world.ask();
  expect(world.posts(), 'a second paid run').toHaveLength(before);
  expect(error).toBeUndefined();
  expect(value).toMatchObject({ status: 'done', runId: NEW_RUN, reuse: 'recovered' });
}
