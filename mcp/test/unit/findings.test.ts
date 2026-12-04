/**
 * How `readFindings` waits for an active run and keeps to its time budgets, with
 * stub ports and a clock that the test drives. Expected values come from plan
 * sections 5 (waiting), 6 (E11, E12, E14, E16, E18) and 9 (T1), and criteria C4,
 * C8 and C21. Times are milliseconds from the start of the call.
 */
import { describe, expect, it } from 'vitest';
import { Failure, type FailureDetails, type FailureKind } from '../../src/application/failures.js';
import { type FindingsOutcome, type FindingsRequest, readFindings } from '../../src/application/findings.js';
import type { Clock, ReviewRecord, RunRecord, RunStatus } from '../../src/application/ports.js';
import { createRunLedger } from '../../src/application/run-ledger.js';
import { SECURITY_ID } from '../fixtures/agents.js';
import { REPO_ID, reviewRecord, RUN_ID, runRecord } from '../fixtures/reads.js';

const aborted = () => new DOMException('The operation was aborted.', 'AbortError');

interface Sleeper {
  readonly at: number;
  readonly ofApplication: boolean;
  readonly wake: () => void;
}

/** Time passes only when the test fires the next sleeper. */
class FakeClock implements Clock {
  time = 0;
  readonly #sleepers = new Set<Sleeper>();

  now(): number {
    return this.time;
  }

  sleep(ms: number, signal: AbortSignal): Promise<void> {
    return this.#wait(ms, signal, true);
  }

  /** How long a stub port takes. */
  delay(ms: number, signal: AbortSignal): Promise<void> {
    return this.#wait(ms, signal, false);
  }

  /** Sleeps that the application began and has neither finished nor aborted. */
  get pending(): number {
    return [...this.#sleepers].filter((sleeper) => sleeper.ofApplication).length;
  }

  /** Moves to the earliest wake-up time and wakes all that are due then. */
  fireNext(): boolean {
    if (this.#sleepers.size === 0) return false;
    this.time = Math.max(this.time, Math.min(...[...this.#sleepers].map((sleeper) => sleeper.at)));
    for (const sleeper of [...this.#sleepers]) {
      if (sleeper.at <= this.time) {
        this.#sleepers.delete(sleeper);
        sleeper.wake();
      }
    }
    return true;
  }

  #wait(ms: number, signal: AbortSignal, ofApplication: boolean): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal.aborted) return reject(aborted());
      const onAbort = (): void => {
        this.#sleepers.delete(sleeper);
        reject(aborted());
      };
      const sleeper: Sleeper = {
        at: this.time + Math.max(0, ms),
        ofApplication,
        wake: () => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        },
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.#sleepers.add(sleeper);
    });
  }
}

/** What one read does: answer, fail, never answer, or any of these after a while. */
type Step = readonly unknown[] | Error | 'hang' | { readonly after: number; readonly then: Step };
const after = (ms: number, then: Step): Step => ({ after: ms, then });

const run = (status: RunStatus, over: Partial<RunRecord> = {}): RunRecord => ({
  ...(runRecord as RunRecord),
  status,
  blockers: status === 'done' ? 2 : null,
  ...over,
});
const RUNNING: Step = [run('running')];
const UNKNOWN: Step = [run('unknown')];
const DONE: Step = [run('done')];
const REVIEW = reviewRecord as ReviewRecord;

interface Script {
  /** One step per read of the runs. The last one repeats. */
  readonly runs?: readonly Step[];
  /** One step per read of the reviews once the runs have shown the run as done. */
  readonly reviews?: readonly Step[];
  /** The reviews before that. */
  readonly early?: Step;
  readonly agents?: Step;
  readonly repos?: Step;
  readonly pulls?: Step;
}

type PortName = 'listAgents' | 'listRepos' | 'listPulls' | 'listRuns' | 'listReviews';
interface Call {
  readonly port: PortName;
  readonly at: number;
  readonly signal: AbortSignal;
}

function stubs(script: Script, waitSeconds: number) {
  const clock = new FakeClock();
  const calls: Call[] = [];
  const runs = script.runs ?? [RUNNING];
  const reviews = script.reviews ?? [[REVIEW]];
  let runReads = 0;
  let reviewReads = 0;
  let isDone = false;

  async function play(step: Step, signal: AbortSignal): Promise<any> {
    if (step instanceof Error) throw step;
    if (step === 'hang') {
      return new Promise((_resolve, reject) => {
        if (signal.aborted) return reject(aborted());
        signal.addEventListener('abort', () => reject(aborted()), { once: true });
      });
    }
    if ('after' in step) {
      await clock.delay(step.after, signal);
      return play(step.then, signal);
    }
    return step;
  }
  const read = (port: PortName, signal: AbortSignal, step: Step) => {
    calls.push({ port, at: clock.time, signal });
    return play(step, signal);
  };
  const next = (steps: readonly Step[], index: number): Step => steps[Math.min(index, steps.length - 1)]!;

  const ports = {
    agents: {
      listAgents: (signal: AbortSignal) =>
        read('listAgents', signal, script.agents ?? [{ id: SECURITY_ID, name: 'Security Reviewer', enabled: true }]),
    },
    repositories: {
      listRepos: (signal: AbortSignal) =>
        read('listRepos', signal, script.repos ?? [{ id: REPO_ID, owner: 'acme', name: 'payments-api' }]),
    },
    pulls: {
      listPulls: (_repoId: string, signal: AbortSignal) =>
        read('listPulls', signal, script.pulls ?? [{ id: 'pull-482', number: 482 }]),
    },
    history: {
      listRuns: async (_pullId: string, signal: AbortSignal) => {
        const answer = await read('listRuns', signal, next(runs, runReads++));
        isDone = (answer as RunRecord[]).some((record) => record.runId === RUN_ID && record.status === 'done');
        return answer;
      },
      listReviews: (_pullId: string, signal: AbortSignal) =>
        read('listReviews', signal, isDone ? next(reviews, reviewReads++) : (script.early ?? [])),
    },
    pullIds: new Map<string, string>(),
    ledger: createRunLedger(),
    clock,
    waitSeconds,
  };
  const timesOf = (port: PortName) => calls.filter((one) => one.port === port).map((one) => one.at);
  return { ports, clock, calls, timesOf };
}

const WITH_RUN: FindingsRequest = { repo: 'acme/payments-api', pr: 482, runId: RUN_ID };
const LATEST: FindingsRequest = { repo: 'acme/payments-api', pr: 482 };

interface Settled {
  readonly value?: FindingsOutcome;
  readonly error?: unknown;
  readonly at: number;
}

/** A call in progress. Time moves only while it waits on the clock. */
function begin(script: Script, waitSeconds = 30, request: FindingsRequest = WITH_RUN) {
  const stub = stubs(script, waitSeconds);
  const caller = new AbortController();
  let settled: Settled | undefined;
  readFindings(stub.ports, request, caller.signal).then(
    (value) => (settled = { value, at: stub.clock.time }),
    (error: unknown) => (settled = { error, at: stub.clock.time }),
  );

  /** Runs until `stop` holds, or until nothing waits on the clock any more. */
  async function until(stop: () => boolean): Promise<void> {
    for (let step = 0; step < 2_000; step++) {
      await new Promise((resolve) => setImmediate(resolve));
      if (stop() || !stub.clock.fireNext()) return;
    }
  }
  async function end(): Promise<Settled> {
    await until(() => settled !== undefined);
    expect(settled, 'the call neither ended nor waits on the clock').toBeDefined();
    return settled!;
  }
  return { ...stub, caller, until, end, settled: () => settled };
}

/** Runs a call to its end, which must leave no sleep behind. */
async function finish(script: Script, waitSeconds?: number, request?: FindingsRequest) {
  const started = begin(script, waitSeconds, request);
  const settled = await started.end();
  expect(started.clock.pending, 'sleeps left behind').toBe(0);
  return { ...started, ...settled };
}

function expectDone(value: FindingsOutcome | undefined): void {
  expect(value).toMatchObject({ status: 'done', review: REVIEW, agentName: 'Security Reviewer', blockers: 2 });
  expect((value as { runningRunId?: string }).runningRunId).toBeUndefined();
}

function expectFailure(error: unknown, kind: FailureKind, details?: FailureDetails): void {
  expect(error).toBeInstanceOf(Failure);
  expect((error as Failure).kind).toBe(kind);
  if (details) expect((error as Failure).details).toMatchObject(details);
}

const TOLERATED: [FailureKind, Failure][] = [
  ['unavailable', new Failure('unavailable')],
  ['no_response', new Failure('no_response')],
  ['server_error', new Failure('server_error')],
  ['rate_limited', new Failure('rate_limited', { retryAfterSeconds: 1 })],
];

describe('readFindings waiting for a run', () => {
  it('reads the runs every 3 s until the run is done, then returns its review and blockers', async () => {
    const { value, timesOf } = await finish({ runs: [RUNNING, RUNNING, DONE] }, 30, {
      ...WITH_RUN,
      agent: SECURITY_ID,
    });
    expectDone(value);
    expect(timesOf('listRuns')).toEqual([0, 3000, 6000]);
    expect(timesOf('listReviews').at(-1)).toBe(6000);
    // Preparation happens once.
    for (const port of ['listAgents', 'listRepos', 'listPulls'] as const) {
      expect(timesOf(port), port).toEqual([0]);
    }
  });

  it.each<[string, Step, FailureKind]>([
    ['fails', [run('failed')], 'run_failed'],
    ['is cancelled', [run('cancelled')], 'run_cancelled'],
    ['is done without a review', DONE, 'review_deleted'],
    ['disappears', [], 'review_deleted'],
  ])('ends when the run %s while it is polled', async (_name, step, kind) => {
    const { error, at } = await finish({ runs: [RUNNING, step], reviews: [[]] });
    expectFailure(error, kind);
    expect(at).toBe(3000);
  });

  it('answers running at the deadline when the last read showed running', async () => {
    const { value, at, timesOf } = await finish({ runs: [RUNNING] }, 10);
    expect(value).toStrictEqual({ status: 'running', runId: RUN_ID });
    expect(timesOf('listRuns').slice(0, 4)).toEqual([0, 3000, 6000, 9000]);
    expect(Math.max(...timesOf('listRuns')), 'a read past the deadline').toBeLessThanOrEqual(10_000);
    expect(at).toBeGreaterThanOrEqual(9000);
    expect(at).toBeLessThanOrEqual(10_000);
  });

  it.each(TOLERATED)('goes on polling after %s', async (_kind, failure) => {
    const { value, timesOf } = await finish({ runs: [RUNNING, failure, failure, DONE] });
    expectDone(value);
    expect(timesOf('listRuns')).toEqual([0, 3000, 6000, 9000]);
  });

  it.each(TOLERATED)('says the status is unknown when %s lasts to the deadline', async (_kind, failure) => {
    const { error, at, timesOf } = await finish({ runs: [RUNNING, failure] }, 10);
    expectFailure(error, 'status_unknown', { runId: RUN_ID });
    expect(at).toBeLessThanOrEqual(10_000);
    expect(timesOf('listRuns').length).toBeGreaterThanOrEqual(3);
  });

  it('answers running when a failed read was followed by one that showed running', async () => {
    const { value } = await finish({ runs: [RUNNING, new Failure('server_error'), RUNNING] }, 10);
    expect(value).toStrictEqual({ status: 'running', runId: RUN_ID });
  });

  it('waits as long as a 429 asks before the next read', async () => {
    const limited = new Failure('rate_limited', { retryAfterSeconds: 7 });
    const { value, timesOf } = await finish({ runs: [RUNNING, limited, DONE] });
    expectDone(value);
    expect(timesOf('listRuns')).toEqual([0, 3000, 10_000]);
  });

  it('does not sleep past the deadline when a 429 asks for longer', async () => {
    const limited = new Failure('rate_limited', { retryAfterSeconds: 60 });
    const { error, at, timesOf } = await finish({ runs: [RUNNING, limited] }, 10);
    expectFailure(error, 'status_unknown', { runId: RUN_ID });
    expect(at).toBeLessThanOrEqual(10_000);
    expect(timesOf('listRuns')).toEqual([0, 3000]);
  });

  it.each<[string, Error]>([
    ['an incompatible answer', new Failure('incompatible')],
    ['a refused host', new Failure('forbidden_host')],
    ['a defect', new TypeError('broken')],
  ])('ends the call on %s, with that failure', async (_name, failure) => {
    const { error, at } = await finish({ runs: [RUNNING, failure, DONE] });
    expect(error).toBe(failure);
    expect(at).toBe(3000);
  });

  it.each(TOLERATED)('reports %s on the first read of the runs as itself', async (_kind, failure) => {
    const { error, at, timesOf } = await finish({ runs: [failure, DONE] });
    expect(error).toBe(failure);
    expect(at).toBe(0);
    expect(timesOf('listRuns')).toEqual([0]);
  });

  it('reports a failure of the first read of the reviews as itself', async () => {
    const failure = new Failure('server_error');
    const { error, at } = await finish({ runs: [DONE], reviews: [failure, [REVIEW]] });
    expect(error).toBe(failure);
    expect(at).toBe(0);
  });

  it('says the status is unknown, not done, for an unrecognised status at the deadline', async () => {
    // A review of the run is there, and must not be taken for the outcome.
    const { error, timesOf } = await finish({ runs: [UNKNOWN], early: [REVIEW] }, 10);
    expectFailure(error, 'status_unknown', { runId: RUN_ID });
    expect(timesOf('listRuns').slice(0, 4)).toEqual([0, 3000, 6000, 9000]);
  });

  it('says the status is unknown when the last read no longer says running', async () => {
    const { error } = await finish({ runs: [RUNNING, UNKNOWN] }, 10);
    expectFailure(error, 'status_unknown', { runId: RUN_ID });
  });

  it('goes on from an unrecognised status to done', async () => {
    const { value, timesOf } = await finish({ runs: [UNKNOWN, DONE] });
    expectDone(value);
    expect(timesOf('listRuns')).toEqual([0, 3000]);
  });

  it.each(TOLERATED)('reads the reviews again after %s on them once the run is done', async (_kind, failure) => {
    const { value } = await finish({ runs: [RUNNING, DONE], reviews: [failure, [REVIEW]] });
    expectDone(value);
  });

  it('says the status is unknown when the reviews of a done run fail to the deadline', async () => {
    const { error, at } = await finish({ runs: [RUNNING, DONE], reviews: [new Failure('server_error')] }, 10);
    expectFailure(error, 'status_unknown', { runId: RUN_ID });
    expect(at).toBeLessThanOrEqual(10_000);
  });

  it('ends on an incompatible answer for the reviews of a done run', async () => {
    const failure = new Failure('incompatible');
    const { error } = await finish({ runs: [RUNNING, DONE], reviews: [failure, [REVIEW]] });
    expect(error).toBe(failure);
  });

  it.each<[string, Script]>([
    ['the run is already done', { runs: [DONE] }],
    ['the run has already failed', { runs: [[run('failed')]] }],
  ])('does not wait when %s', async (_name, script) => {
    const { at, timesOf } = await finish(script);
    expect(at).toBe(0);
    expect(timesOf('listRuns')).toEqual([0]);
  });

  it('does not wait without run_id, with an active run', async () => {
    const { value, at, timesOf } = await finish({ runs: [RUNNING] }, 30, LATEST);
    expect(value).toStrictEqual({ status: 'running', runId: RUN_ID });
    expect(at).toBe(0);
    expect(timesOf('listRuns')).toEqual([0]);
  });
});

describe('readFindings within its budgets', () => {
  const PREPARATION: [string, keyof Script, PortName][] = [
    ['the agents', 'agents', 'listAgents'],
    ['the repositories', 'repos', 'listRepos'],
    ['the pull requests', 'pulls', 'listPulls'],
  ];

  async function expectPreparationTimeout(script: Script, waitSeconds: number, limit: number, request = WITH_RUN) {
    const { error, at, calls, timesOf } = await finish(script, waitSeconds, { ...request, agent: SECURITY_ID });
    expectFailure(error, 'preparation_timeout');
    // No run is involved, so the text must not speak of starting one.
    expect((error as Failure).details?.beforeStart).toBeFalsy();
    expect(at).toBe(limit);
    expect(calls.at(-1)!.signal.aborted, 'the read was not stopped').toBe(true);
    expect(timesOf('listRuns')).toEqual([]);
  }

  it.each(PREPARATION)('gives up preparing when %s do not come', async (_name, key) => {
    await expectPreparationTimeout({ [key]: 'hang' }, 10, 7500);
  });

  it('applies the same limit without run_id', async () => {
    await expectPreparationTimeout({ repos: 'hang' }, 10, 7500, LATEST);
  });

  it.each([
    [10, 7500],
    [30, 22_500],
    [100, 75_000],
    [600, 75_000],
  ])('with a wait of %i s prepares for at most %i ms', async (waitSeconds, limit) => {
    await expectPreparationTimeout({ pulls: 'hang' }, waitSeconds, limit);
  });

  it('counts the limit from the start of the call, not per read', async () => {
    const agents = [{ id: SECURITY_ID }];
    await expectPreparationTimeout({ agents: after(5000, agents), repos: 'hang' }, 10, 7500);
  });

  it('accepts a slow pull request list within the limit', async () => {
    const pulls = after(59_000, [{ id: 'pull-482', number: 482 }]);
    const { value, at } = await finish({ pulls, runs: [DONE] }, 100);
    expectDone(value);
    expect(at).toBe(59_000);
  });

  it('does not count the reads of runs and reviews as preparation', async () => {
    const { value, at } = await finish({ runs: [after(8000, DONE)] }, 10);
    expectDone(value);
    expect(at).toBe(8000);
  });

  it('counts the wait deadline from the start of the call, preparation included', async () => {
    const pulls = after(5000, [{ id: 'pull-482', number: 482 }]);
    const { value, at, timesOf } = await finish({ pulls, runs: [RUNNING] }, 10);
    expect(value).toStrictEqual({ status: 'running', runId: RUN_ID });
    expect(timesOf('listRuns').slice(0, 2)).toEqual([5000, 8000]);
    expect(Math.max(...timesOf('listRuns')), 'a read past the deadline').toBeLessThanOrEqual(10_000);
    expect(at).toBeGreaterThanOrEqual(8000);
    expect(at).toBeLessThanOrEqual(10_000);
  });

  it('lets the reviews of a run that finished in time arrive after the deadline', async () => {
    const { value, at } = await finish({ runs: [RUNNING, DONE], reviews: [after(8000, [REVIEW])] }, 10);
    expectDone(value);
    expect(at).toBe(11_000);
  });

  it.each<[string, Script]>([
    ['a read of the runs', { runs: [RUNNING, 'hang'] }],
    ['a read of the reviews', { runs: [RUNNING, DONE], reviews: ['hang'] }],
  ])('stops %s that hangs during polling, within 10 s after the deadline', async (_name, script) => {
    const { error, at, calls } = await finish(script, 10);
    expectFailure(error, 'status_unknown', { runId: RUN_ID });
    expect(at).toBeGreaterThanOrEqual(10_000);
    expect(at).toBeLessThanOrEqual(20_000);
    expect(calls.at(-1)!.signal.aborted).toBe(true);
  });

  it('stops a first read of the runs that never answers, within the ceiling', async () => {
    const { error, at, calls } = await finish({ runs: ['hang'] }, 10);
    expect(error).toBeInstanceOf(Failure);
    expect(at).toBeLessThanOrEqual(20_000);
    expect(calls.at(-1)!.signal.aborted).toBe(true);
  });
});

describe('readFindings when the caller gives up', () => {
  it('stops sleeping between reads and reads no more', async () => {
    const call = begin({ runs: [RUNNING] });
    const reads = () => call.timesOf('listRuns').length;
    await call.until(() => reads() === 2);
    expect(call.settled(), 'the call is no longer waiting').toBeUndefined();
    call.caller.abort();
    const { error, at } = await call.end();
    expect(error).toBeDefined();
    expect(at).toBe(3000);
    expect(reads()).toBe(2);
    expect(call.clock.pending).toBe(0);
  });

  it.each<[string, Script, PortName, number]>([
    ['preparing', { pulls: 'hang' }, 'listPulls', 1],
    ['polling the runs', { runs: [RUNNING, 'hang'] }, 'listRuns', 2],
    ['reading the reviews', { runs: [RUNNING, DONE], reviews: ['hang'] }, 'listReviews', 2],
  ])('stops the read in progress while %s', async (_name, script, port, nth) => {
    const call = begin(script);
    await call.until(() => call.timesOf(port).length === nth);
    expect(call.settled(), 'the call is no longer waiting').toBeUndefined();
    const { signal } = call.calls.at(-1)!;
    const sent = call.calls.length;
    call.caller.abort();
    expect(signal.aborted).toBe(true);
    const { error } = await call.end();
    expect(error).toBeDefined();
    expect(call.calls).toHaveLength(sent);
    expect(call.clock.pending).toBe(0);
  });
});
