/**
 * What `runAgentOnPull` reports about its progress, with stub ports and a clock
 * that the test drives. Expected values come from plan section 5 (the progress
 * rule): preparing before the first request, started after the POST succeeded,
 * then waiting about every 10 s with the whole seconds since the call began. A
 * report must never change what the call does. `newProcess().ask` also asserts
 * that no sleep of the application is left when the call ends.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Failure, type FailureKind } from '../../src/application/failures.js';
import type { ReviewRunProgress } from '../../src/application/review-run.js';
import {
  after,
  askOnce,
  expectFailure,
  NEW_RUN,
  newProcess,
  type Poll,
  type Reported,
  type Script,
  type Settled,
} from '../support/review-run-stubs.js';

const PREPARING = { stage: 'preparing' } as const;
const STARTED = { stage: 'started' } as const;

/** "About every 10 s". */
const SHORTEST = 9_000;
const LONGEST = 11_000;

const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown): void => void unhandled.push(reason);
beforeEach(() => {
  unhandled.length = 0;
  process.on('unhandledRejection', onUnhandled);
});
afterEach(() => {
  process.off('unhandledRejection', onUnhandled);
});

const stagesOf = (reports: readonly Reported[]) => reports.map((one) => one.progress.stage);
const progressOf = (reports: readonly Reported[]) => reports.map((one) => one.progress);

/** `count` polls that show the run as running, and then `end`. A poll is 3 s. */
const runningThen = (count: number, ...end: Poll[]): Poll[] => [...Array<Poll>(count).fill('running'), ...end];

/**
 * Preparing, started, and then waiting only, each with the whole seconds since the
 * call began, about every 10 s from the start of the run to the end of the call.
 */
function expectRhythm({ reports, at: end }: Settled): void {
  expect(stagesOf(reports).slice(0, 2)).toEqual(['preparing', 'started']);
  const started = reports[1]!;
  const waiting = reports.slice(2);
  expect(waiting.length, 'no waiting was reported').toBeGreaterThan(0);

  let previous = started.at;
  waiting.forEach((one, index) => {
    expect(one.progress).toStrictEqual({ stage: 'waiting', seconds: Math.floor(one.at / 1_000) });
    expect(one.at - previous, `ms before waiting report ${index + 1}`).toBeLessThanOrEqual(LONGEST);
    // The first may follow the start sooner, if the rhythm is counted from the entry of the call.
    if (index > 0) expect(one.at - previous, `ms before waiting report ${index + 1}`).toBeGreaterThanOrEqual(SHORTEST);
    previous = one.at;
  });
  expect(end - previous, 'ms without a report before the end').toBeLessThanOrEqual(LONGEST);
}

describe('runAgentOnPull reports where it is', () => {
  it('reports preparing before the first request, and started once the POST has succeeded', async () => {
    // The POST takes 5 s, and the run is done 6 s later: too soon for a waiting report.
    const { value, reports } = await askOnce({ post: after(5_000, 'ok') });
    expect(value).toMatchObject({ status: 'done', runId: NEW_RUN });
    expect(progressOf(reports)).toStrictEqual([PREPARING, STARTED]);
    expect(reports[0], 'preparing').toMatchObject({ at: 0, portCalls: 0, started: 0 });
    expect(reports[1], 'started').toMatchObject({ at: 5_000, started: 1 });
  });

  it('reports waiting about every 10 s with the whole seconds since the call began', async () => {
    // The run starts 11.5 s into the call, so seconds counted from the POST would differ.
    const outcome = await askOnce({
      agents: [after(4_500, 'ok')],
      pull: [after(4_000, 'ok')],
      post: after(3_000, 'ok'),
      runs: runningThen(12, 'done'),
    });
    expect(outcome.value).toMatchObject({ status: 'done', runId: NEW_RUN });
    expectRhythm(outcome);
    expect(outcome.reports.length - 2).toBeGreaterThanOrEqual(3);
  });

  it('counts the seconds of a second call from its own start', async () => {
    const stub = newProcess({ runs: runningThen(8, 'done') });
    await stub.ask();
    const second = await stub.ask();
    expectRhythm(second);
  });

  it.each<[string, Script]>([
    ['a poll that hangs', { runs: ['running', 'hang'] }],
    ['polls that each take 25 s', { runs: [after(25_000, 'running'), after(25_000, 'done')] }],
    [
      'a 429 that asks for 40 s',
      { runs: ['running', new Failure('rate_limited', { retryAfterSeconds: 40 }), 'done'] },
    ],
  ])('keeps the rhythm through %s', async (_name, script) => {
    expectRhythm(await askOnce(script));
  });
});

describe('runAgentOnPull that starts no run', () => {
  it.each<[string, Script, FailureKind]>([
    ['the agents cannot be read', { agents: [new Failure('server_error')] }, 'server_error'],
    ['the repositories cannot be read', { repos: [new Failure('unavailable')] }, 'unavailable'],
    ['the pull request cannot be read', { pull: [new Failure('incompatible')] }, 'incompatible'],
    // 75 s without a run: nothing is waited for, so nothing says so.
    ['the preparation runs out of time', { pull: ['hang'] }, 'preparation_timeout'],
    ['the POST fails', { post: new Failure('start_unknown') }, 'start_unknown'],
    ['the POST fails after 14 s', { post: after(14_000, new Failure('start_unknown')) }, 'start_unknown'],
  ])('reports only that it is preparing when %s', async (_name, script, kind) => {
    const stub = newProcess(script);
    const { error, reports } = await stub.ask();
    expectFailure(error, kind);
    await stub.drain();
    expect(progressOf(reports)).toStrictEqual([PREPARING]);
  });
});

/** One run for each way a call with a started run can end, each after a waiting report is due. */
const ENDINGS: [string, Script][] = [
  ['done', { runs: runningThen(5, 'done') }],
  ['still running', { runs: ['running'] }],
  ['a failed run', { runs: runningThen(5, 'failed') }],
  ['a cancelled run', { runs: runningThen(5, 'cancelled') }],
  ['a deleted review', { runs: runningThen(5, 'done'), reviews: ['none'] }],
  ['an unknown status', { runs: runningThen(5, new Failure('incompatible')) }],
];

describe('runAgentOnPull once it has its outcome', () => {
  it.each(ENDINGS)('reports nothing more after %s', async (_name, script) => {
    const stub = newProcess(script);
    const { at, reports } = await stub.ask();
    const atTheEnd = progressOf(reports);
    await stub.drain();

    expect(progressOf(reports)).toStrictEqual(atTheEnd);
    expect(stagesOf(reports)).toContain('waiting');
    for (const one of reports) expect(one.at).toBeLessThanOrEqual(at);
    const seconds = reports.flatMap((one) => (one.progress.stage === 'waiting' ? [one.progress.seconds] : []));
    seconds.slice(1).forEach((value, i) => expect(value).toBeGreaterThan(seconds[i]!));
  });
});

const throwingAt =
  (stage: ReviewRunProgress['stage'] | 'every stage') =>
  (progress: ReviewRunProgress): void => {
    if (stage === 'every stage' || progress.stage === stage) throw new Error('SECRET-message-of-a-report');
  };

/** What the caller gets and what the call did, to compare two calls. */
const effectOf = ({ value, error, at, names }: Settled) => ({
  value,
  failure: error instanceof Failure ? { kind: error.kind, details: error.details } : error,
  at,
  names,
});

describe('runAgentOnPull with a report that throws', () => {
  it.each(['preparing', 'started', 'waiting', 'every stage'] as const)(
    'gives the same run and result when it throws at %s',
    async (stage) => {
      const script: Script = { runs: runningThen(8, 'done') };
      const expected = await askOnce(script);
      const stub = newProcess(script);
      const outcome = await stub.ask(throwingAt(stage));
      await stub.drain();

      expect(effectOf(outcome)).toStrictEqual(effectOf(expected));
      expect(outcome.value).toMatchObject({ status: 'done', runId: NEW_RUN });
      expect(outcome.names.filter((name) => name === 'startReview')).toHaveLength(1);
      // The throw has to have happened for the above to say anything.
      if (stage !== 'every stage') expect(stagesOf(outcome.reports)).toContain(stage);
      else expect(outcome.reports.length).toBeGreaterThan(0);
      expect(unhandled).toEqual([]);
    },
  );

  it.each(ENDINGS)('keeps the outcome of %s', async (_name, script) => {
    const expected = await askOnce(script);
    const stub = newProcess(script);
    const outcome = await stub.ask(throwingAt('every stage'));
    await stub.drain();

    expect(effectOf(outcome)).toStrictEqual(effectOf(expected));
    expect(outcome.reports.length, 'nothing was reported').toBeGreaterThan(0);
    expect(unhandled).toEqual([]);
  });

  it('keeps the failure of a POST', async () => {
    const outcome = await newProcess({ post: new Failure('start_unknown') }).ask(throwingAt('every stage'));
    expectFailure(outcome.error, 'start_unknown');
    expect(stagesOf(outcome.reports)).toEqual(['preparing']);
    expect(unhandled).toEqual([]);
  });
});
