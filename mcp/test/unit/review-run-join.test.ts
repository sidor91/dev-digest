/**
 * When `runAgentOnPull` joins an active run of the same agent and pull request
 * instead of paying for a new one, with stub ports and a clock that the test
 * drives. Expected values come from plan sections 4.2 (step 3 and A19), 5 and 6
 * and criterion C5, and from the user's decisions of 2026-12-04. Calls in
 * progress at the same time are in review-run-section.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { Failure, type FailureKind } from '../../src/application/failures.js';
import type { CommitRecord, RunStatus } from '../../src/application/ports.js';
import { runUuid } from '../fixtures/history.js';
import { reviewRecord } from '../fixtures/reads.js';
import {
  AGENT,
  afterRanAt,
  FOREIGN_RUN,
  foreignRun,
  HEAD,
  NEW_RUN,
  newWorld,
  NEXT_HEAD,
  NEXT_RUN,
  OTHER_AGENT,
  PULL,
  RAN_AT,
  type StubRun,
  type WorldOptions,
} from '../support/shared-runs.js';

const MINUTE = 60_000;

const head = (authoredAt: string | null): CommitRecord => ({ sha: HEAD, authoredAt });
const other = (authoredAt: string | null): CommitRecord => ({ sha: 'sha-of-another-commit', authoredAt });

function expectFailure(error: unknown, kind: FailureKind, runId?: string): void {
  expect(error, 'the call did not fail').toBeInstanceOf(Failure);
  expect((error as Failure).kind).toBe(kind);
  if (runId !== undefined) expect((error as Failure).details).toMatchObject({ runId });
}

describe('runAgentOnPull reads the runs before it starts one', () => {
  it('reads them once, after the pull request and before the POST', async () => {
    const world = newWorld();
    const { names } = await world.ask();
    expect(names.slice(0, names.indexOf('startReview') + 1)).toEqual([
      'listAgents',
      'listRepos',
      'listPulls',
      'getPull',
      'listRuns',
      'startReview',
    ]);
    expect(world.calls.find((one) => one.port === 'listRuns')!.args).toEqual([PULL]);
  });

  it.each<[string, Error]>([
    ['unavailable', new Failure('unavailable')],
    ['server_error', new Failure('server_error')],
    ['incompatible', new Failure('incompatible')],
    ['rate_limited', new Failure('rate_limited', { retryAfterSeconds: 7 })],
  ])('starts nothing when that read fails with %s, and passes the failure on', async (_name, failure) => {
    const world = newWorld();
    world.state.broken.listRuns = failure;
    const { error } = await world.ask();
    expect(world.posts(), 'a POST without having seen the runs').toEqual([]);
    expect(error).toBe(failure);
  });

  it('gives up, and starts nothing, at the preparation limit when that read never answers', async () => {
    const world = newWorld();
    world.hold('listRuns');
    const call = await world.start();
    await world.finish(call);
    expect(world.posts()).toEqual([]);
    expectFailure(call.error, 'preparation_timeout');
    expect((call.error as Failure).details).toMatchObject({ beforeStart: true });
    expect(call.endedAt).toBe(75_000);
    expect(world.calls.at(-1)!.signal.aborted, 'the read was not stopped').toBe(true);
  });

  it('starts nothing when that read answers after the limit, even one that ignores its signal', async () => {
    const world = newWorld();
    const read = world.hold('listRuns', { deaf: true });
    const call = await world.start();
    await world.advance(76_000);
    read.release();
    await world.finish(call);
    expect(world.posts(), 'a POST after the limit').toEqual([]);
    expectFailure(call.error, 'preparation_timeout');
    expect((call.error as Failure).details).toMatchObject({ beforeStart: true });
  });
});

describe('runAgentOnPull with an active run made elsewhere', () => {
  /** Nothing proves that the run is older than the head. */
  const UNPROVEN: [string, WorldOptions][] = [
    ['the head commit has no date', { commits: [other(afterRanAt(60 * MINUTE)), head(null)] }],
    [
      'the run has no ran_at',
      { commits: [head(afterRanAt(60 * MINUTE))], foreign: [foreignRun({ startedAt: null })] },
    ],
    ['the head is not among the commits', { commits: [other(afterRanAt(60 * MINUTE))] }],
    ['the pull request has no commits', { commits: [] }],
    ['the head commit is older than the run', { commits: [head(afterRanAt(-MINUTE))] }],
    ['the head commit is 59.999 s later than the run', { commits: [head(afterRanAt(59_999))] }],
    ['the head commit is exactly 60 s later than the run', { commits: [head(afterRanAt(60_000))] }],
    // 11:00:30 UTC. Compared as text it would look two hours later than the run.
    ['the head commit date with an offset is 30 s later', { commits: [head('2026-11-30T13:00:30+02:00')] }],
  ];

  it.each(UNPROVEN)('joins it and claims no head when %s', async (_name, options) => {
    const world = newWorld({ foreign: [foreignRun()], ...options });
    const { value, error } = await world.ask();
    expect(world.posts(), 'a second paid run').toEqual([]);
    expect(error).toBeUndefined();
    expect(value).toMatchObject({ status: 'done', runId: FOREIGN_RUN, reuse: 'active', requestedHeadSha: null });
  });

  it.each<[string, string]>([
    ['60.001 s later than the run', afterRanAt(60_001)],
    ['an hour later than the run', afterRanAt(60 * MINUTE)],
    // 12:00 UTC. Compared as text it would look four hours before the run.
    ['an hour later, written with an offset', '2026-11-30T07:00:00-05:00'],
  ])('starts a new run when the head commit is %s', async (_name, authoredAt) => {
    // The head is not the first commit, so the first date is not taken for its own.
    const world = newWorld({ foreign: [foreignRun()], commits: [other(RAN_AT), head(authoredAt)] });
    const { value, names } = await world.ask();
    expect(names.indexOf('listRuns'), 'the runs were not read first').toBeLessThan(names.indexOf('startReview'));
    expect(world.posts()).toEqual([[PULL, AGENT]]);
    expect(value).toMatchObject({ status: 'done', runId: NEW_RUN, reuse: 'none', requestedHeadSha: HEAD });
  });

  it.each<[string, RunStatus]>([
    ['done', 'done'],
    ['failed', 'failed'],
    ['cancelled', 'cancelled'],
    ['in a status this server does not know', 'unknown'],
  ])('does not join a run that is %s', async (_name, end) => {
    const world = newWorld({ foreign: [foreignRun({ endsAt: 0, end })] });
    const { value, names } = await world.ask();
    expect(names.indexOf('listRuns'), 'the runs were not read first').toBeLessThan(names.indexOf('startReview'));
    expect(world.posts()).toHaveLength(1);
    expect(value).toMatchObject({ status: 'done', runId: NEW_RUN, reuse: 'none', requestedHeadSha: HEAD });
  });

  it.each<[string, string | null]>([
    ['another agent', OTHER_AGENT],
    ['no agent', null],
  ])('does not join an active run of %s', async (_name, agentId) => {
    const world = newWorld({ foreign: [foreignRun({ agentId, endsAt: Infinity })] });
    const { value, names } = await world.ask();
    expect(names.indexOf('listRuns'), 'the runs were not read first').toBeLessThan(names.indexOf('startReview'));
    expect(world.posts()).toHaveLength(1);
    expect(value).toMatchObject({ status: 'done', runId: NEW_RUN, reuse: 'none' });
  });

  it('joins it also when the agent id is asked for in upper case', async () => {
    const world = newWorld({ foreign: [foreignRun()] });
    const { value } = await world.ask({ agent: AGENT.toUpperCase() });
    expect(world.posts()).toEqual([]);
    expect(value).toMatchObject({ runId: FOREIGN_RUN, reuse: 'active' });
  });

  it('gives the review, name and blockers of the joined run, and no head', async () => {
    const world = newWorld({ foreign: [foreignRun()] });
    const { value } = await world.ask();
    expect(value).toStrictEqual({
      status: 'done',
      runId: FOREIGN_RUN,
      reuse: 'active',
      requestedHeadSha: null,
      review: { ...reviewRecord, runId: FOREIGN_RUN, agentId: AGENT, agentName: 'Name on the review' },
      agentName: 'Name on the review',
      blockers: 2,
    });
    expect(world.posts()).toEqual([]);
  });

  it('gives running with the joined run when the wait runs out on it', async () => {
    const world = newWorld({ foreign: [foreignRun({ endsAt: Infinity })], waitSeconds: 10 });
    const { value, error } = await world.ask();
    expect(world.posts(), 'a second paid run').toEqual([]);
    expect(error).toBeUndefined();
    expect(value).toMatchObject({ status: 'running', runId: FOREIGN_RUN, reuse: 'active', requestedHeadSha: null });
  });

  it('joins the one with the latest ran_at of several', async () => {
    const latest = runUuid(61);
    const runs = [
      foreignRun({ runId: runUuid(60), startedAt: afterRanAt(MINUTE) }),
      foreignRun({ runId: latest, startedAt: afterRanAt(2 * MINUTE) }),
      foreignRun({ runId: runUuid(62), startedAt: RAN_AT }),
    ];
    const world = newWorld({ foreign: runs });
    const { value } = await world.ask();
    expect(world.posts()).toEqual([]);
    expect(value).toMatchObject({ runId: latest, reuse: 'active' });
  });

  // Both orders, so that the place in the list cannot decide it.
  it.each(['first', 'last'])('takes one without ran_at for the oldest, also when it is listed %s', async (place) => {
    const dated = runUuid(64);
    const runs = [foreignRun({ startedAt: null }), foreignRun({ runId: dated })];
    const world = newWorld({ foreign: place === 'first' ? runs : [...runs].reverse() });
    const { value } = await world.ask();
    expect(world.posts(), 'a second paid run').toEqual([]);
    expect(value).toMatchObject({ runId: dated, reuse: 'active', requestedHeadSha: null });
  });

  it('joins the one that is not proven stale beside one that is', async () => {
    const unproven = runUuid(63);
    const runs: StubRun[] = [
      foreignRun({ startedAt: RAN_AT }),
      foreignRun({ runId: unproven, startedAt: afterRanAt(90_000) }),
    ];
    // 120 s after the first run began, and 30 s after the second.
    const world = newWorld({ foreign: runs, commits: [head(afterRanAt(120_000))] });
    const { value } = await world.ask();
    expect(world.posts()).toEqual([]);
    expect(value).toMatchObject({ runId: unproven, reuse: 'active', requestedHeadSha: null });
  });

  it('starts a new run when every active one is proven stale', async () => {
    const runs = [foreignRun(), foreignRun({ runId: runUuid(63), startedAt: afterRanAt(30_000) })];
    const world = newWorld({ foreign: runs, commits: [head(afterRanAt(60 * MINUTE))] });
    const { value, names } = await world.ask();
    expect(names.indexOf('listRuns'), 'the runs were not read first').toBeLessThan(names.indexOf('startReview'));
    expect(world.posts()).toHaveLength(1);
    expect(value).toMatchObject({ runId: NEW_RUN, reuse: 'none' });
  });
});

describe('runAgentOnPull with an active run that this process started', () => {
  /** A process whose first call has run out of its wait of 10 s on its own run. */
  async function withRunningRun(options: WorldOptions = {}) {
    const world = newWorld({ runLasts: Infinity, waitSeconds: 10, ...options });
    const first = await world.ask();
    expect(first.value).toMatchObject({ status: 'running', runId: NEW_RUN });
    return world;
  }

  /** The run ends 6 s from now, within the next call. */
  const endSoon = (world: ReturnType<typeof newWorld>, runId = NEW_RUN): void => {
    world.runOf(runId).endsAt = world.clock.time + 6_000;
  };

  it('joins it on the same head, claims that head, and starts nothing', async () => {
    const world = await withRunningRun();
    endSoon(world);
    const { value } = await world.ask();
    expect(world.posts(), 'a second paid run').toHaveLength(1);
    expect(value).toMatchObject({ status: 'done', runId: NEW_RUN, reuse: 'active', requestedHeadSha: HEAD });
  });

  it('gives running, as joined and not as foreign, when the wait runs out again', async () => {
    const world = await withRunningRun();
    const { value } = await world.ask();
    expect(world.posts()).toHaveLength(1);
    expect(value).toMatchObject({ status: 'running', runId: NEW_RUN, reuse: 'active' });
    expect((value as { requestedHeadSha?: unknown }).requestedHeadSha, 'taken for a foreign run').not.toBeNull();
  });

  it('joins it on the same head, whatever the date of the head commit says', async () => {
    const world = await withRunningRun();
    // By the dates alone, a run made elsewhere would be proven stale.
    world.state.commits = [head(afterRanAt(24 * 60 * MINUTE))];
    endSoon(world);
    const { value } = await world.ask();
    expect(world.posts()).toHaveLength(1);
    expect(value).toMatchObject({ runId: NEW_RUN, reuse: 'active', requestedHeadSha: HEAD });
  });

  // The new head has no date, so by the rule for a run made elsewhere it would be joined.
  it('does not join it on another head, and starts a new run', async () => {
    const world = await withRunningRun();
    world.state.head = NEXT_HEAD;
    world.state.commits = [head(null), { sha: NEXT_HEAD, authoredAt: null }];
    const { value } = await world.ask();
    expect(world.posts()).toHaveLength(2);
    expect(value).toMatchObject({ status: 'running', runId: NEXT_RUN, reuse: 'none' });
  });

  it('joins the one of the current head, not a newer one of another head', async () => {
    const world = await withRunningRun();
    world.state.head = NEXT_HEAD;
    expect((await world.ask()).value).toMatchObject({ runId: NEXT_RUN });
    // The branch is back where it was.
    world.state.head = HEAD;
    endSoon(world);
    const { value } = await world.ask();
    expect(world.posts()).toHaveLength(2);
    expect(value).toMatchObject({ status: 'done', runId: NEW_RUN, reuse: 'active', requestedHeadSha: HEAD });
  });

  // Plan 4.2 (A19), confirmed by the user on 2026-12-04: an own active run on an older head does
  // not keep the call from joining a run made elsewhere that is not proven stale.
  it('on another head, joins an unproven active run made elsewhere and starts nothing', async () => {
    const world = await withRunningRun();
    world.state.head = NEXT_HEAD;
    world.state.commits = [{ sha: NEXT_HEAD, authoredAt: null }];
    world.runs.unshift(foreignRun({ endsAt: Infinity }));
    const { value } = await world.ask();
    expect(world.posts(), 'a second paid run').toHaveLength(1);
    expect(value).toMatchObject({ status: 'running', runId: FOREIGN_RUN, reuse: 'active', requestedHeadSha: null });
  });

  it('prefers it over a newer active run made elsewhere', async () => {
    const world = await withRunningRun();
    world.runs.unshift(foreignRun({ startedAt: afterRanAt(60 * MINUTE), endsAt: Infinity }));
    endSoon(world);
    const { value } = await world.ask();
    expect(world.posts()).toHaveLength(1);
    expect(value).toMatchObject({ runId: NEW_RUN, reuse: 'active', requestedHeadSha: HEAD });
  });

  it('joins it after a call that could not tell its status', async () => {
    const world = newWorld({ runLasts: Infinity, waitSeconds: 10 });
    const posting = world.hold('startReview');
    const first = await world.start();
    world.state.broken.listRuns = new Failure('server_error');
    posting.release();
    await world.finish(first);
    expectFailure(first.error, 'status_unknown', NEW_RUN);

    delete world.state.broken.listRuns;
    endSoon(world);
    const { value } = await world.ask();
    expect(world.posts()).toHaveLength(1);
    expect(value).toMatchObject({ status: 'done', runId: NEW_RUN, reuse: 'active', requestedHeadSha: HEAD });
  });

  it('still knows it as its own after 29 minutes', async () => {
    const world = await withRunningRun();
    world.clock.time += 29 * MINUTE;
    endSoon(world);
    const { value } = await world.ask();
    expect(world.posts()).toHaveLength(1);
    expect(value).toMatchObject({ runId: NEW_RUN, reuse: 'active', requestedHeadSha: HEAD });
  });

  it('takes it for a run made elsewhere after 31 minutes', async () => {
    const world = await withRunningRun();
    world.clock.time += 31 * MINUTE;
    endSoon(world);
    const { value } = await world.ask();
    expect(world.posts()).toHaveLength(1);
    expect(value).toMatchObject({ runId: NEW_RUN, reuse: 'active', requestedHeadSha: null });
  });
});

/** Every failure of a read that polling does not tolerate. */
const FATAL: [string, Error][] = [
  ['incompatible', new Failure('incompatible')],
  ['forbidden_host', new Failure('forbidden_host')],
  ['pull_not_found', new Failure('pull_not_found')],
  ['internal', new Failure('internal')],
  ['a TypeError', new TypeError('SECRET-message-of-a-port')],
];

/** A call that has joined the foreign run and now waits for it. */
async function joined(foreign: Partial<StubRun> = {}) {
  const world = newWorld({ foreign: [foreignRun(foreign)], waitSeconds: 20 });
  const call = await world.start();
  expect(world.posts(), 'a second paid run').toEqual([]);
  expect(call.settled).toBe(false);
  return { world, call };
}

describe('runAgentOnPull on how a joined run ends', () => {
  it.each<[string, RunStatus | 'gone', boolean, FailureKind]>([
    ['failed', 'failed', false, 'run_failed'],
    ['was cancelled', 'cancelled', false, 'run_cancelled'],
    ['is done without its review', 'done', true, 'review_deleted'],
    ['is no longer listed', 'gone', false, 'review_deleted'],
  ])('reports a run that %s as that, and starts nothing', async (_name, end, noReviews, kind) => {
    const { world, call } = await joined({ end });
    world.state.noReviews = noReviews;
    await world.finish(call);
    expectFailure(call.error, kind);
    expect(world.posts()).toEqual([]);
  });

  const CASES = (['listRuns', 'listReviews'] as const).flatMap((port) =>
    FATAL.map(([name, error]) => [name, port, error] as const),
  );

  it.each(CASES)('turns %s from %s into an unknown status with the joined run id', async (_name, port, error) => {
    const { world, call } = await joined();
    world.state.broken[port] = error;
    await world.finish(call);
    expectFailure(call.error, 'status_unknown', FOREIGN_RUN);
    expect((call.error as Failure).details?.beforeStart).toBeFalsy();
    expect(world.posts()).toEqual([]);
  });

  it('says the status is unknown when a tolerated failure lasts to the end of the wait', async () => {
    const { world, call } = await joined();
    world.state.broken.listRuns = new Failure('unavailable');
    await world.finish(call);
    expectFailure(call.error, 'status_unknown', FOREIGN_RUN);
    expect(world.posts()).toEqual([]);
  });

  it('polls past a tolerated failure and gives the result', async () => {
    const { world, call } = await joined();
    world.state.broken.listRuns = new Failure('server_error');
    await world.advance(7_000);
    delete world.state.broken.listRuns;
    await world.finish(call);
    expect(call.value).toMatchObject({ status: 'done', runId: FOREIGN_RUN, reuse: 'active' });
    expect(world.posts()).toEqual([]);
  });

  it('stays an abort, not an unknown status, when the caller cancels', async () => {
    const { world, call } = await joined({ endsAt: Infinity });
    call.abort();
    await world.finish(call);
    expect(call.error).toBeDefined();
    expect(call.error).not.toBeInstanceOf(Failure);
    expect((call.error as Error).name).toBe('AbortError');
    expect(world.posts()).toEqual([]);
  });

  it('gives the same for a run of its own that it has joined', async () => {
    const world = newWorld({ runLasts: Infinity, waitSeconds: 10 });
    await world.ask();
    const call = await world.start();
    world.state.broken.listRuns = new Failure('incompatible');
    await world.finish(call);
    expect(world.posts(), 'a second paid run').toHaveLength(1);
    expectFailure(call.error, 'status_unknown', NEW_RUN);
  });
});

describe('runAgentOnPull progress for a joined run', () => {
  it('reports preparing and waiting, and never that a run was started', async () => {
    const world = newWorld({ foreign: [foreignRun({ endsAt: 30_000 })] });
    const { value, stages } = await world.ask();
    expect(world.posts(), 'a second paid run').toEqual([]);
    expect(value).toMatchObject({ runId: FOREIGN_RUN });
    expect(stages).not.toContain('started');
    expect(stages[0]).toBe('preparing');
    expect(stages.slice(1).length, 'no waiting was reported').toBeGreaterThan(0);
    expect(new Set(stages.slice(1))).toEqual(new Set(['waiting']));
  });
});
