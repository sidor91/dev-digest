/**
 * Steps for the tests about a POST whose outcome is unknown, over the world of
 * shared-runs.ts. A gate on the POST fails it, so the stub starts no run of its
 * own: a run that DevDigest started anyway is added by the test.
 */
import { expect } from 'vitest';
import { Failure } from '../../src/application/failures.js';
import type { ReviewRunRequest } from '../../src/application/review-run.js';
import { runUuid } from '../fixtures/history.js';
import { AGENT, afterRanAt, newWorld, PULL, type StubRun } from './shared-runs.js';

export type World = ReturnType<typeof newWorld>;

/** A run that DevDigest started for a POST whose answer was lost. */
export const LOST_RUN = runUuid(200);

/** A new run in DevDigest, as of now. By default it is done 6 s from now. */
export function appears(world: World, over: Partial<StubRun> = {}): void {
  world.runs.unshift({
    runId: LOST_RUN,
    pullId: PULL,
    agentId: AGENT,
    startedAt: afterRanAt(world.clock.time),
    endsAt: world.clock.time + 6_000,
    end: 'done',
    ...over,
  });
}

/** A call whose POST is in flight. `lose` ends that POST with an unknown outcome. */
export async function inPost(world: World, over: Partial<ReviewRunRequest> = {}) {
  const posting = world.hold('startReview');
  const before = world.count('startReview');
  const call = await world.start(over);
  expect(world.count('startReview'), 'no POST was sent').toBe(before + 1);
  return { call, lose: () => posting.fail(new Failure('start_unknown')) };
}

/** A call to its end whose POST had an unknown outcome. `meanwhile` happens while it is in flight. */
export async function lostPost(world: World, meanwhile: () => void = () => {}) {
  const { call, lose } = await inPost(world);
  meanwhile();
  lose();
  await world.finish(call);
  return call;
}

/** A process that has had one POST with an unknown outcome and has seen no run of it. */
export async function afterUnseenRun(options: Parameters<typeof newWorld>[0] = {}): Promise<World> {
  const world = newWorld(options);
  const call = await lostPost(world);
  expect(call.error).toMatchObject({ kind: 'start_unknown' });
  await world.advance(1_000);
  return world;
}
