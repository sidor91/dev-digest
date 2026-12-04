/**
 * When `readFindings` counts as the delivery of a run that this process started,
 * so that `runAgentOnPull` no longer gives its result again. It does when it
 * returns that run's review, or says that the run failed, was cancelled or lost
 * its review, with the caller still there and within 50 s of its own entry. Both
 * use cases share one ledger. Expected values come from plan section 4.2
 * (delivery) and criterion C6, and from the user's decisions of 2026-12-04.
 */
import { describe, expect, it } from 'vitest';
import { Failure, type FailureKind } from '../../src/application/failures.js';
import type { RunStatus } from '../../src/application/ports.js';
import { expectFailure, expectNewRun, expectRecovered, undelivered } from '../support/delivery.js';
import {
  afterRanAt,
  FOREIGN_RUN,
  foreignRun,
  NEW_RUN,
  newWorld,
  type StubRun,
} from '../support/shared-runs.js';

const WITH_RUN = { runId: NEW_RUN };
const HOUR = 3_600_000;

type World = ReturnType<typeof newWorld>;

/** The run of this process ended this way, and nobody has been told. */
async function unseen(end: RunStatus | 'gone', { noReviews = false, foreign = [] as StubRun[] } = {}) {
  const world = newWorld({ foreign });
  const call = await world.start();
  call.abort();
  await world.finish(call);
  world.runOf(NEW_RUN).end = end;
  world.state.noReviews = noReviews;
  await world.advance(10_000);
  return world;
}

/** The next run call says that the run failed, and starts nothing. */
async function expectStillFailed(world: World): Promise<void> {
  await world.advance(1);
  const { error } = await world.ask();
  expect(world.posts(), 'a second paid run').toHaveLength(1);
  expectFailure(error, 'run_failed');
}

const HOW: [string, { runId?: string }][] = [
  ['asked by its run_id', WITH_RUN],
  ['asked for the latest', {}],
];

describe('readFindings as the delivery of a run', () => {
  it.each(HOW)('is one when it returns the review of the run, %s', async (_name, request) => {
    const world = await undelivered();
    const { value } = await world.read(request);
    expect(value).toMatchObject({ status: 'done', review: { runId: NEW_RUN } });
    await expectNewRun(world);
  });

  it.each(
    HOW.flatMap(([how, request]) =>
      (
        [
          ['failed', 'failed', 'run_failed'],
          ['was cancelled', 'cancelled', 'run_cancelled'],
        ] as [string, RunStatus, FailureKind][]
      ).map(([name, end, kind]) => [name, how, request, end, kind] as const),
    ),
  )('is one when it says that the run %s, %s', async (_name, _how, request, end, kind) => {
    const world = await unseen(end);
    expectFailure((await world.read(request)).error, kind);
    await expectNewRun(world);
  });

  it.each<[string, RunStatus | 'gone', boolean]>([
    ['is done without its review', 'done', true],
  ])('is one when it says that the run %s', async (_name, end, noReviews) => {
    const world = await unseen(end, { noReviews });
    expectFailure((await world.read(WITH_RUN)).error, 'review_deleted');
    world.state.noReviews = false;
    await expectNewRun(world);
  });

  it('is one when it has waited for the run and returns its review', async () => {
    const world = newWorld({ runLasts: 15_000 });
    const call = await world.start();
    call.abort();
    await world.finish(call);
    const { value } = await world.read(WITH_RUN);
    expect(value).toMatchObject({ status: 'done', review: { runId: NEW_RUN } });
    await expectNewRun(world);
  });

  it('is one however long ago the run was started', async () => {
    const world = await undelivered();
    await world.advance(100_000);
    await world.read(WITH_RUN);
    await expectNewRun(world);
  });

  /** A read of the findings that ends exactly `ms` after it began. */
  async function readEndedAt(world: World, ms: number) {
    const from = world.clock.time;
    const reviews = world.hold('listReviews');
    const call = await world.startFindings(WITH_RUN);
    await world.advance(ms);
    reviews.release();
    await world.finish(call);
    expect(call.endedAt! - from).toBe(ms);
    expect(call.value).toMatchObject({ status: 'done' });
  }

  it('is one when it takes 49.999 s', async () => {
    const world = await undelivered();
    await readEndedAt(world, 49_999);
    await expectNewRun(world);
  });

  it.each([50_000, 60_000])('is not one when it takes %i ms', async (ms) => {
    const world = await undelivered();
    await readEndedAt(world, ms);
    await expectRecovered(world);
  });

  it('is not one when it says too slowly that the run failed', async () => {
    const world = await unseen('failed');
    const runs = world.hold('listRuns');
    const call = await world.startFindings(WITH_RUN);
    await world.advance(50_000);
    runs.release();
    await world.finish(call);
    expectFailure(call.error, 'run_failed');
    await expectStillFailed(world);
  });

  it.each([false, true])('is not one when the caller cancels (the read ignores it: %s)', async (deaf) => {
    const world = await undelivered();
    const reviews = world.hold('listReviews', { deaf });
    const call = await world.startFindings(WITH_RUN);
    call.abort();
    reviews.release();
    await world.finish(call);
    await expectRecovered(world);
  });

  it('is not one when it cannot read the reviews', async () => {
    const world = await undelivered();
    world.state.broken.listReviews = new Failure('incompatible');
    expectFailure((await world.read(WITH_RUN)).error, 'incompatible');
    delete world.state.broken.listReviews;
    await expectRecovered(world);
  });

  it.each(HOW)('is not one when it answers that the run is still running, %s', async (_name, request) => {
    const world = newWorld({ runLasts: 30_000, waitSeconds: 10 });
    const call = await world.start();
    call.abort();
    await world.finish(call);
    const { value } = await world.read(request);
    expect(value).toMatchObject({ status: 'running', runId: NEW_RUN });
    await world.advance(30_000);
    await expectRecovered(world);
  });
});

describe('readFindings answering with another run than the undelivered one', () => {
  /** A review from before the run of this process. */
  const older = (over: Partial<StubRun> = {}): StubRun =>
    foreignRun({ startedAt: afterRanAt(-HOUR), endsAt: 0, reviewedAt: afterRanAt(-HOUR), ...over });

  it('with an older review, while its own run failed, delivers nothing', async () => {
    const world = await unseen('failed', { foreign: [older()] });
    const { value } = await world.read();
    expect(value).toMatchObject({ status: 'done', review: { runId: FOREIGN_RUN } });
    await expectStillFailed(world);
  });

  it('with an older review, while its own run is running, delivers nothing', async () => {
    const world = newWorld({ foreign: [older()], runLasts: 15_000 });
    const call = await world.start();
    call.abort();
    await world.finish(call);
    const { value } = await world.read();
    expect(value).toMatchObject({ status: 'done', review: { runId: FOREIGN_RUN }, runningRunId: NEW_RUN });
    await world.advance(20_000);
    await expectRecovered(world);
  });

  it('asked for another run by its run_id, delivers nothing', async () => {
    const world = await undelivered({ foreign: [older()] });
    await world.read({ runId: FOREIGN_RUN });
    await expectRecovered(world);
  });

  it('saying that another run failed delivers nothing', async () => {
    const world = await undelivered({ foreign: [older({ end: 'failed' })] });
    expectFailure((await world.read({ runId: FOREIGN_RUN })).error, 'run_failed');
    await expectRecovered(world);
  });
});
