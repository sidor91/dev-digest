/**
 * Stub ports for `runAgentOnPull` with a clock that the test drives, for the
 * tests about timing and about a run that has already been started. A read can be
 * slow, never answer, ignore its signal or fail. Times are milliseconds from the
 * start of the call.
 */
import { expect } from 'vitest';
import { Failure, type FailureDetails, type FailureKind } from '../../src/application/failures.js';
import type { AgentRecord, Clock, ReviewRecord, RunRecord, RunStatus } from '../../src/application/ports.js';
import {
  type ReviewRunOutcome,
  type ReviewRunPorts,
  type ReviewRunProgress,
  runAgentOnPull,
} from '../../src/application/review-run.js';
import { createRunLedger } from '../../src/application/run-ledger.js';
import { runUuid } from '../fixtures/history.js';
import { REPO_ID, reviewRecord, runRecord } from '../fixtures/reads.js';

export const AGENT_ID = 'abcdef12-3456-4abc-8def-abcdefabcdef';
export const NEW_RUN = runUuid(100);
export const NEXT_RUN = runUuid(101);
const OLD_RUN = runUuid(7);
export const PULL = 'pull-482';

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
      if (signal.aborted) return reject(signal.reason);
      const onAbort = (): void => {
        this.#sleepers.delete(sleeper);
        reject(signal.reason);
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

/** A step that takes `ms`. A deaf one answers even after its signal has aborted. */
class Later<S> {
  constructor(
    readonly ms: number,
    readonly then: S | Later<S>,
    readonly deaf: boolean,
  ) {}
}

export const after = <S>(ms: number, then: S): Later<S> => new Later(ms, then, false);
export const deafAfter = <S>(ms: number, then: S): Later<S> => new Later(ms, then, true);

/** What a step does at once: answer, fail or never answer. */
type Now<A> = A | Error | 'hang';
type Step<A> = Now<A> | Later<Now<A>>;

export type Read = Step<'ok'>;
/** The status of the started run as one read of the runs shows it, or `gone`. */
export type Poll = Step<RunStatus | 'gone'>;
/** The review of the started run, or no review at all. */
export type Reviews = Step<'ok' | 'none'>;

/** Every list is read by read, and its last step repeats. */
export interface Script {
  agents?: readonly Read[];
  repos?: readonly Read[];
  pulls?: readonly Read[];
  /** The single pull request reads. */
  pull?: readonly Read[];
  /** The POST, which takes no signal. */
  post?: Step<'ok'>;
  /** The reads of the runs that follow the POST of the call. */
  runs?: readonly Poll[];
  /** The reads of the reviews. */
  reviews?: readonly Reviews[];
  /** The id that the pull request list gives, read by read. */
  listed?: readonly string[];
}

export type PortName =
  | 'listAgents'
  | 'listRepos'
  | 'listPulls'
  | 'getPull'
  | 'startReview'
  | 'listRuns'
  | 'listReviews';

export interface Call {
  readonly port: PortName;
  readonly at: number;
  readonly signal: AbortSignal;
}

const never = new AbortController().signal;

const OK = ['ok'] as const;
/** By default the new run is running on the first read and done on the next. */
const POLLS: readonly Poll[] = ['running', 'done'];

const run = (runId: string, status: RunStatus): RunRecord => ({
  ...(runRecord as RunRecord),
  runId,
  status,
  blockers: status === 'done' ? 2 : null,
});

function stubs(script: Script, waitSeconds: number) {
  const clock = new FakeClock();
  const calls: Call[] = [];
  const counts = new Map<PortName, number>();
  const started: string[] = [];
  let polls = 0;
  /** How many runs had been started when the current call began. */
  let startedBefore = 0;
  const beginCall = (): void => void (startedBefore = started.length);

  const record = (port: PortName, signal: AbortSignal): number => {
    calls.push({ port, at: clock.time, signal });
    const index = counts.get(port) ?? 0;
    counts.set(port, index + 1);
    return index;
  };
  const nth = <T>(steps: readonly T[], index: number): T => steps[Math.min(index, steps.length - 1)]!;

  async function play<A>(step: Step<A>, signal: AbortSignal): Promise<A> {
    if (step instanceof Later) {
      await clock.delay(step.ms, step.deaf ? never : signal);
      return play(step.then as Step<A>, step.deaf ? never : signal);
    }
    if (step instanceof Error) throw step;
    if (step === 'hang') {
      return new Promise((_resolve, reject) => {
        if (signal.aborted) return reject(signal.reason);
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    }
    return step as A;
  }

  const prepare = async <T>(
    port: PortName,
    signal: AbortSignal,
    steps: readonly Read[] | undefined,
    answer: T,
  ): Promise<T> => {
    const index = record(port, signal);
    await play(nth(steps ?? OK, index), signal);
    return answer;
  };

  const agent: AgentRecord = {
    id: AGENT_ID,
    name: 'Security Reviewer',
    description: '',
    model: 'm',
    enabled: true,
    avgCostUsd: null,
  };

  const ports: ReviewRunPorts = {
    agents: { listAgents: (signal) => prepare('listAgents', signal, script.agents, [agent]) },
    repositories: {
      listRepos: (signal) =>
        prepare('listRepos', signal, script.repos, [{ id: REPO_ID, owner: 'acme', name: 'payments-api' }]),
    },
    pulls: {
      listPulls: (_repoId, signal) => {
        const listed = script.listed ?? [PULL];
        const id = nth(listed, counts.get('listPulls') ?? 0);
        return prepare('listPulls', signal, script.pulls, [{ id, number: 482 }]);
      },
      getPull: (pullId, signal) =>
        prepare('getPull', signal, script.pull, { id: pullId, number: 482, headSha: 'head', commits: [] }),
    },
    history: {
      listRuns: async (_pullId, signal) => {
        record('listRuns', signal);
        const old = run(OLD_RUN, 'done');
        // Nothing is active before the POST of a call, so there is no run to join. That
        // read takes no step of the script: the runs of earlier calls have finished.
        if (started.length === startedBefore) return [old, ...started.map((runId) => run(runId, 'done'))];
        const current = started.at(-1)!;
        const status = await play(nth(script.runs ?? POLLS, polls++), signal);
        return status === 'gone' ? [old] : [old, run(current, status)];
      },
      listReviews: async (_pullId, signal) => {
        const index = record('listReviews', signal);
        const answer = await play(nth(script.reviews ?? OK, index), signal);
        if (answer === 'none') return [];
        return [{ ...(reviewRecord as ReviewRecord), runId: started.at(-1) ?? OLD_RUN }];
      },
    },
    starter: {
      startReview: async () => {
        record('startReview', never);
        await play(script.post ?? 'ok', never);
        const runId = [NEW_RUN, NEXT_RUN][started.length]!;
        started.push(runId);
        polls = 0;
        return { runId };
      },
    },
    pullIds: new Map(),
    ledger: createRunLedger(),
    clock,
    waitSeconds,
  };
  return { ports, clock, calls, started, beginCall };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

export interface Settled {
  readonly value?: ReviewRunOutcome;
  readonly error?: unknown;
  /** When the call ended. */
  readonly at: number;
  /** The port calls of this call only. */
  readonly calls: readonly Call[];
  readonly names: readonly PortName[];
  timesOf(port: PortName): number[];
  /** What the call reported, in order. A report made after the call ended is added too. */
  readonly reports: readonly Reported[];
}

export interface Reported {
  readonly progress: ReviewRunProgress;
  /** When it was reported, from the start of the call. */
  readonly at: number;
  /** How many port calls the call had made by then. */
  readonly portCalls: number;
  /** How many POSTs of this call had succeeded by then. */
  readonly started: number;
}

/** A process with its cache and clock. `ask` runs one call to its end. */
export function newProcess(script: Script = {}, waitSeconds = 100) {
  const stub = stubs(script, waitSeconds);

  /** `onReport` runs inside the `report` of the call, so it can make that throw. */
  async function ask(onReport: (progress: ReviewRunProgress) => void = () => {}): Promise<Settled> {
    const first = stub.calls.length;
    const from = stub.clock.time;
    const runsBefore = stub.started.length;
    stub.beginCall();
    const reports: Reported[] = [];
    const report = (progress: ReviewRunProgress): void => {
      reports.push({
        progress,
        at: stub.clock.time - from,
        portCalls: stub.calls.length - first,
        started: stub.started.length - runsBefore,
      });
      onReport(progress);
    };
    let settled: { value?: ReviewRunOutcome; error?: unknown; at: number } | undefined;
    runAgentOnPull(
      stub.ports,
      { repo: 'acme/payments-api', pr: 482, agent: AGENT_ID },
      new AbortController().signal,
      report,
    ).then(
      (value) => (settled = { value, at: stub.clock.time - from }),
      (error: unknown) => (settled = { error, at: stub.clock.time - from }),
    );
    for (let step = 0; step < 2_000 && settled === undefined; step++) {
      await tick();
      if (settled === undefined && !stub.clock.fireNext()) break;
    }
    expect(settled, 'the call neither ended nor waits on the clock').toBeDefined();
    expect(stub.clock.pending, 'sleeps left behind').toBe(0);

    const all = stub.calls.slice(first).map((one) => ({ ...one, at: one.at - from }));
    const post = all.findIndex((one) => one.port === 'startReview');
    // These tests are about the polls, so the read of the runs before the POST is left
    // out here. review-run.test.ts and review-run-join.test.ts require it.
    const calls = all.filter((one, i) => !(one.port === 'listRuns' && i < post));
    return {
      ...settled!,
      calls,
      names: calls.map((one) => one.port),
      reports,
      timesOf: (port) => calls.filter((one) => one.port === port).map((one) => one.at),
    };
  }

  /** Lets every late answer arrive, and returns the ports that were called in all. */
  async function drain(): Promise<PortName[]> {
    for (let step = 0; step < 2_000; step++) {
      await tick();
      if (!stub.clock.fireNext()) break;
    }
    await tick();
    return stub.calls.map((one) => one.port);
  }

  return { ask, drain, script };
}

/** One call in a new process. */
export const askOnce = (script: Script = {}, waitSeconds?: number): Promise<Settled> =>
  newProcess(script, waitSeconds).ask();

export function expectFailure(error: unknown, kind: FailureKind, details?: FailureDetails): void {
  expect(error, 'the call did not fail').toBeInstanceOf(Failure);
  expect((error as Failure).kind).toBe(kind);
  if (details) expect((error as Failure).details).toMatchObject(details);
}
