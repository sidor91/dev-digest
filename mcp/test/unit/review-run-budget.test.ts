/**
 * The time budget of `runAgentOnPull`, with stub ports and a clock that the test
 * drives. Expected values come from plan sections 4.2, 5 (waiting), 6 (E16, E18)
 * and 9 (T1), criterion C4 and requirement R13. Times are milliseconds from the
 * start of the call.
 */
import { describe, expect, it } from 'vitest';
import { Failure, type FailureKind } from '../../src/application/failures.js';
import {
  after,
  askOnce,
  deafAfter,
  expectFailure,
  NEW_RUN,
  newProcess,
  type PortName,
  type Read,
  type Script,
} from '../support/review-run-stubs.js';

const PREPARATION: [string, 'agents' | 'repos' | 'pulls' | 'pull', PortName][] = [
  ['the agents', 'agents', 'listAgents'],
  ['the repositories', 'repos', 'listRepos'],
  ['the pull request list', 'pulls', 'listPulls'],
  ['the single pull request', 'pull', 'getPull'],
];

const TOLERATED: [FailureKind, Failure][] = [
  ['unavailable', new Failure('unavailable')],
  ['no_response', new Failure('no_response')],
  ['server_error', new Failure('server_error')],
  ['rate_limited', new Failure('rate_limited', { retryAfterSeconds: 1 })],
];

/**
 * The running outcome of a run that this call started, and nothing else in it.
 * The head of the stubs is `head`; a running outcome may carry it or leave it out.
 */
function expectRunningOutcome(value: object | undefined): void {
  const { requestedHeadSha, ...rest } = { ...value } as { requestedHeadSha?: unknown };
  expect(rest).toStrictEqual({ status: 'running', runId: NEW_RUN, reuse: 'none' });
  expect([undefined, 'head']).toContain(requestedHeadSha);
}

/** A call that gave up before the POST, at `limit`, with the read in progress stopped. */
async function expectPreparationTimeout(script: Script, waitSeconds: number, limit: number) {
  const { error, at, calls, names } = await askOnce(script, waitSeconds);
  expectFailure(error, 'preparation_timeout', { beforeStart: true });
  expect(at).toBe(limit);
  expect(calls.at(-1)!.signal.aborted, 'the read was not stopped').toBe(true);
  expect(names).not.toContain('startReview');
}

describe('runAgentOnPull preparing within its limit', () => {
  it.each(PREPARATION)('gives up, and starts nothing, on a read of %s that never answers', async (_name, key) => {
    await expectPreparationTimeout({ [key]: ['hang'] }, 10, 7500);
  });

  it.each([
    [10, 7500],
    [30, 22_500],
    [100, 75_000],
    [600, 75_000],
  ])('with a wait of %i s prepares for at most %i ms', async (waitSeconds, limit) => {
    await expectPreparationTimeout({ pulls: ['hang'] }, waitSeconds, limit);
  });

  it('counts the limit over all reads from the start of the call, not per read', async () => {
    const script: Script = {
      agents: [after(30_000, 'ok')],
      repos: [after(20_000, 'ok')],
      pulls: [after(20_000, 'ok')],
      pull: [after(10_000, 'ok')],
    };
    await expectPreparationTimeout(script, 100, 75_000);
  });

  it.each(PREPARATION)(
    'starts nothing when a read of %s answers after the limit, even one that ignores its signal',
    async (_name, key, port) => {
      const stub = newProcess({ [key]: [deafAfter<Read>(8000, 'ok')] }, 10);
      const { error } = await stub.ask();
      const all = await stub.drain();
      expect(all, 'a POST after the limit').not.toContain('startReview');
      expectFailure(error, 'preparation_timeout', { beforeStart: true });
      expect(all.at(-1)).toBe(port);
    },
  );

  it.each<[string, Script]>([
    ['the read of the cached id', { pull: ['ok', 'hang'] }],
    ['the repositories', { pull: ['ok', after(5000, new Failure('pull_not_found'))], repos: ['ok', 'hang'] }],
    ['the pull request list', { pull: ['ok', after(5000, new Failure('pull_not_found'))], pulls: ['ok', 'hang'] }],
    [
      'the read of the new id',
      { pull: ['ok', after(5000, new Failure('pull_not_found')), 'hang'], listed: ['pull-482', 'pull-new'] },
    ],
  ])('keeps the one limit while a stale cached id is resolved again, with a hang on %s', async (_name, script) => {
    const stub = newProcess(script, 10);
    expect((await stub.ask()).value).toMatchObject({ status: 'done' });

    const second = await stub.ask();
    expectFailure(second.error, 'preparation_timeout', { beforeStart: true });
    expect(second.at).toBe(7500);
    expect(second.calls.at(-1)!.signal.aborted, 'the read was not stopped').toBe(true);
    expect(second.names).not.toContain('startReview');
  });

  it('starts the run when the pull request list takes 59 s with a wait of 100 s', async () => {
    const { value, timesOf } = await askOnce({ pulls: [after(59_000, 'ok')], runs: ['done'] });
    expect(value).toMatchObject({ status: 'done', runId: NEW_RUN });
    expect(timesOf('startReview')).toEqual([59_000]);
  });

  it('starts the run when all reads together end just inside the limit', async () => {
    const { value, timesOf } = await askOnce({
      agents: [after(30_000, 'ok')],
      repos: [after(20_000, 'ok')],
      pulls: [after(20_000, 'ok')],
      pull: [after(4000, 'ok')],
      runs: ['done'],
    });
    expect(value).toMatchObject({ status: 'done', runId: NEW_RUN });
    expect(timesOf('startReview')).toEqual([74_000]);
  });
});

describe('runAgentOnPull when the wait runs out on a running run', () => {
  it('gives the running outcome with the run id, and asks for nothing but reads', async () => {
    const { value, at, names, timesOf } = await askOnce({ runs: ['running'] });
    expectRunningOutcome(value);
    expect(at).toBeGreaterThanOrEqual(97_000);
    expect(at).toBeLessThanOrEqual(100_000);
    const polls = timesOf('listRuns');
    expect(polls.slice(0, 3)).toEqual([3000, 6000, 9000]);
    expect(Math.max(...polls), 'a read past the wait').toBeLessThanOrEqual(100_000);
    expect(names.slice(0, 5)).toEqual(['listAgents', 'listRepos', 'listPulls', 'getPull', 'startReview']);
    expect(new Set(names.slice(5))).toEqual(new Set(['listRuns']));
  });

  it('counts the wait from the start of the call, preparation included', async () => {
    const { value, at, timesOf } = await askOnce({ pulls: [after(5000, 'ok')], runs: ['running'] }, 10);
    expectRunningOutcome(value);
    expect(timesOf('listRuns')[0]).toBe(8000);
    expect(at).toBeLessThanOrEqual(10_000);
  });

  // The preparation limit is 7.5 s, and the client gives a POST 15 s.
  it.each([
    ['after the wait', 2000, 9000],
    ['more than 10 s after the wait', 7000, 14_000],
  ])('gives it for a POST that answers %s', async (_name, preparation, post) => {
    const script: Script = { agents: [after(preparation, 'ok')], post: after(post, 'ok'), runs: ['running'] };
    const { value, names } = await askOnce(script, 10);
    expectRunningOutcome(value);
    expect(names.filter((name) => name === 'startReview')).toHaveLength(1);
  });

  it('gives it when the last read, begun in time, answers after the wait', async () => {
    const { value, at } = await askOnce({ runs: ['running', 'running', after(8000, 'running')] }, 10);
    expectRunningOutcome(value);
    expect(at).toBeLessThanOrEqual(20_000);
  });

  it.each(TOLERATED)('gives it when a poll that failed with %s was followed by one showing running', async (_kind, failure) => {
    const { value } = await askOnce({ runs: ['running', failure, 'running'] }, 10);
    expectRunningOutcome(value);
  });
});

describe('runAgentOnPull when the wait ends and the run is not seen as running', () => {
  async function expectStatusUnknown(script: Script, waitSeconds = 10, latest = waitSeconds * 1000) {
    const { error, at, names } = await askOnce(script, waitSeconds);
    expectFailure(error, 'status_unknown', { runId: NEW_RUN });
    expect(at).toBeLessThanOrEqual(latest);
    expect(names.filter((name) => name === 'startReview')).toHaveLength(1);
    return names;
  }

  it('never takes an unknown status for done, also with a review of the run there', async () => {
    const names = await expectStatusUnknown({ runs: ['unknown'], reviews: ['ok'] });
    expect(names.filter((name) => name === 'listRuns').length).toBeGreaterThanOrEqual(3);
  });

  it('says so when the last read no longer says running', async () => {
    await expectStatusUnknown({ runs: ['running', 'unknown'] });
  });

  it.each(TOLERATED)('says so when %s lasts to the end of the wait', async (_kind, failure) => {
    await expectStatusUnknown({ runs: ['running', failure] });
  });

  it.each(TOLERATED)('says so when the reviews of a done run fail with %s to the end', async (_kind, failure) => {
    await expectStatusUnknown({ runs: ['done'], reviews: [failure] });
  });

  it.each<[string, Script]>([
    ['a read of the runs', { runs: ['running', 'hang'] }],
    ['a read of the reviews', { runs: ['done'], reviews: ['hang'] }],
  ])('stops %s that hangs, within 10 s after the wait', async (_name, script) => {
    await expectStatusUnknown(script, 10, 20_000);
  });
});

describe('runAgentOnPull polling past a transient failure', () => {
  it.each(TOLERATED)('goes on after %s on the runs and gives the result', async (_kind, failure) => {
    const { value, timesOf } = await askOnce({ runs: ['running', failure, failure, 'done'] });
    expect(value).toMatchObject({ status: 'done', runId: NEW_RUN });
    expect(timesOf('listRuns')).toEqual([3000, 6000, 9000, 12_000]);
  });

  it.each(TOLERATED)('goes on after %s on the reviews and gives the result', async (_kind, failure) => {
    const { value } = await askOnce({ runs: ['done'], reviews: [failure, 'ok'] });
    expect(value).toMatchObject({ status: 'done', runId: NEW_RUN });
  });

  it.each([
    [1, 9000],
    [7, 13_000],
  ])('after a 429 asking for %i s polls next at %i ms', async (retryAfterSeconds, next) => {
    const limited = new Failure('rate_limited', { retryAfterSeconds });
    const { value, timesOf } = await askOnce({ runs: ['running', limited, 'done'] });
    expect(value).toMatchObject({ status: 'done' });
    expect(timesOf('listRuns')).toEqual([3000, 6000, next]);
  });

  it('does not sleep past the end of the wait when a 429 asks for longer', async () => {
    const limited = new Failure('rate_limited', { retryAfterSeconds: 60 });
    const { error, at, timesOf } = await askOnce({ runs: ['running', limited] }, 10);
    expectFailure(error, 'status_unknown', { runId: NEW_RUN });
    expect(at).toBeLessThanOrEqual(10_000);
    expect(timesOf('listRuns')).toEqual([3000, 6000]);
  });
});
