/**
 * One process of `runAgentOnPull` over a stub DevDigest whose runs it does not
 * own alone: runs made elsewhere, a head that can move, and several calls in
 * progress at once. The clock moves only when the test says so, and any port
 * call can be held until the test lets it go. Times are milliseconds of that
 * clock.
 */
import { expect } from 'vitest';
import { type FindingsOutcome, type FindingsRequest, readFindings } from '../../src/application/findings.js';
import type { AgentRecord, Clock, CommitRecord, ReviewRecord, RunRecord, RunStatus } from '../../src/application/ports.js';
import {
  type ReviewRunOutcome,
  type ReviewRunPorts,
  type ReviewRunProgress,
  type ReviewRunRequest,
  runAgentOnPull,
} from '../../src/application/review-run.js';
import { createRunLedger } from '../../src/application/run-ledger.js';
import { runUuid } from '../fixtures/history.js';
import { REPO_ID, reviewRecord, runRecord } from '../fixtures/reads.js';

export const AGENT = 'abcdef12-3456-4abc-8def-abcdefabcdef';
export const OTHER_AGENT = 'fedcba98-7654-4fed-8cba-fedcbafedcba';
export const PULL = 'pull-482';
export const OTHER_PULL = 'pull-48';
export const HEAD = 'sha-of-the-head';
export const NEXT_HEAD = 'sha-after-a-push';
/** The runs that the POSTs of this process start, in order. */
export const NEW_RUN = runUuid(100);
export const NEXT_RUN = runUuid(101);
/** A run made elsewhere. */
export const FOREIGN_RUN = runUuid(55);

/** When a run made elsewhere began, unless a test says otherwise. */
export const RAN_AT = '2026-11-30T11:00:00.000Z';
export const afterRanAt = (ms: number): string => new Date(Date.parse(RAN_AT) + ms).toISOString();

export const REQUEST: ReviewRunRequest = { repo: 'acme/payments-api', pr: 482, agent: AGENT };

/** The last argument of `runAgentOnPull`: it builds the reply of the call. */
export type Present = (outcome: ReviewRunOutcome) => unknown;

// Seen with `unknown` in and out, so that a test can return anything from `present`.
const runWith = runAgentOnPull as unknown as (
  ports: ReviewRunPorts,
  request: ReviewRunRequest,
  signal: AbortSignal,
  report: (progress: ReviewRunProgress) => void,
  present?: Present,
) => Promise<unknown>;

interface Sleeper {
  readonly at: number;
  readonly wake: () => void;
}

/** Every sleeper is one of the application: the stubs never use the clock. */
class FakeClock implements Clock {
  time = 0;
  readonly #sleepers = new Set<Sleeper>();

  now(): number {
    return this.time;
  }

  sleep(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal.aborted) return reject(signal.reason);
      const onAbort = (): void => {
        this.#sleepers.delete(sleeper);
        reject(signal.reason);
      };
      const sleeper: Sleeper = {
        at: this.time + Math.max(0, ms),
        wake: () => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        },
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.#sleepers.add(sleeper);
    });
  }

  get pending(): number {
    return this.#sleepers.size;
  }

  next(): number | undefined {
    return this.#sleepers.size === 0 ? undefined : Math.min(...[...this.#sleepers].map((sleeper) => sleeper.at));
  }

  fireNext(): boolean {
    const next = this.next();
    if (next === undefined) return false;
    this.time = Math.max(this.time, next);
    for (const sleeper of [...this.#sleepers]) {
      if (sleeper.at <= this.time) {
        this.#sleepers.delete(sleeper);
        sleeper.wake();
      }
    }
    return true;
  }
}

/** A run as DevDigest keeps it: `running` until `endsAt`, and `end` from then on. */
export interface StubRun {
  readonly runId: string;
  readonly pullId: string;
  readonly agentId: string | null;
  readonly startedAt: string | null;
  endsAt: number;
  end: RunStatus | 'gone';
  /** When its review was saved. By default that of the review fixture. */
  reviewedAt?: string;
}

export const foreignRun = (over: Partial<StubRun> = {}): StubRun => ({
  runId: FOREIGN_RUN,
  pullId: PULL,
  agentId: AGENT,
  startedAt: RAN_AT,
  endsAt: 6_000,
  end: 'done',
  ...over,
});

export type PortName =
  | 'listAgents'
  | 'listRepos'
  | 'listPulls'
  | 'getPull'
  | 'startReview'
  | 'listRuns'
  | 'listReviews';

export interface PortCall {
  readonly port: PortName;
  readonly args: readonly string[];
  readonly at: number;
  readonly signal: AbortSignal;
}

/** A port call that waits for the test. */
export interface Gate {
  release(): void;
  fail(error: Error): void;
}

interface Held {
  readonly port: PortName;
  /** Waits even after its signal has aborted. */
  readonly deaf: boolean;
  readonly done: Promise<void>;
}

/** A call of a use case, in progress or ended. */
export interface Pending<T = ReviewRunOutcome> {
  readonly settled: boolean;
  /** What the call returned. With a `present` of its own it is what that gave. */
  readonly value: T | undefined;
  readonly error: unknown;
  readonly endedAt: number | undefined;
  readonly stages: readonly ReviewRunProgress['stage'][];
  abort(): void;
}

export interface WorldOptions {
  /** Runs made elsewhere, listed in this order. */
  readonly foreign?: readonly StubRun[];
  readonly head?: string;
  /** By default the head commit has no date, so no run can be proven older than it. */
  readonly commits?: readonly CommitRecord[];
  /** How long a run started here is `running`. */
  readonly runLasts?: number;
  readonly waitSeconds?: number;
}

const never = new AbortController().signal;
const tick = () => new Promise((resolve) => setImmediate(resolve));
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await tick();
}

export function newWorld({
  foreign = [],
  head = HEAD,
  commits = [{ sha: head, authoredAt: null }],
  runLasts = 6_000,
  waitSeconds = 100,
}: WorldOptions = {}) {
  const clock = new FakeClock();
  const calls: PortCall[] = [];
  const held: Held[] = [];
  const runs: StubRun[] = foreign.map((run) => ({ ...run }));
  let starts = 0;
  const state = {
    head,
    commits,
    /** From now on, every call of such a port fails with this. */
    broken: {} as Partial<Record<PortName, Error>>,
    /** The done runs have no review any more. */
    noReviews: false,
  };

  async function enter(port: PortName, signal: AbortSignal, ...args: string[]): Promise<void> {
    calls.push({ port, args, at: clock.time, signal });
    const index = held.findIndex((one) => one.port === port);
    if (index >= 0) {
      const [gate] = held.splice(index, 1);
      await new Promise<void>((resolve, reject) => {
        const onAbort = (): void => reject(signal.reason);
        if (!gate!.deaf) {
          if (signal.aborted) return onAbort();
          signal.addEventListener('abort', onAbort, { once: true });
        }
        gate!.done.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
      });
    }
    const broken = state.broken[port];
    if (broken) throw broken;
  }

  const statusOf = (run: StubRun): RunStatus | 'gone' => (clock.time < run.endsAt ? 'running' : run.end);

  const listedRuns = (pullId: string): RunRecord[] =>
    runs.flatMap((run) => {
      const status = statusOf(run);
      if (run.pullId !== pullId || status === 'gone') return [];
      const record: RunRecord = {
        ...(runRecord as RunRecord),
        runId: run.runId,
        agentId: run.agentId,
        agentName: 'Name on the run',
        startedAt: run.startedAt,
        status,
        blockers: status === 'done' ? 2 : null,
      };
      return [record];
    });

  const reviewOfRun = (run: StubRun): ReviewRecord => ({
    ...(reviewRecord as ReviewRecord),
    runId: run.runId,
    agentId: run.agentId,
    agentName: 'Name on the review',
    ...(run.reviewedAt && { createdAt: run.reviewedAt }),
  });

  const agent = (id: string, name: string): AgentRecord => ({
    id,
    name,
    description: '',
    model: 'm',
    enabled: true,
    avgCostUsd: null,
  });

  const ports: ReviewRunPorts = {
    agents: {
      listAgents: async (signal) => {
        await enter('listAgents', signal);
        return [agent(AGENT, 'Listed name'), agent(OTHER_AGENT, 'Other listed name')];
      },
    },
    repositories: {
      listRepos: async (signal) => {
        await enter('listRepos', signal);
        return [{ id: REPO_ID, owner: 'acme', name: 'payments-api' }];
      },
    },
    pulls: {
      listPulls: async (repoId, signal) => {
        await enter('listPulls', signal, repoId);
        return [
          { id: OTHER_PULL, number: 48 },
          { id: PULL, number: 482 },
        ];
      },
      getPull: async (pullId, signal) => {
        await enter('getPull', signal, pullId);
        return { id: pullId, number: pullId === PULL ? 482 : 48, headSha: state.head, commits: state.commits };
      },
    },
    history: {
      listRuns: async (pullId, signal) => {
        await enter('listRuns', signal, pullId);
        return listedRuns(pullId);
      },
      listReviews: async (pullId, signal) => {
        await enter('listReviews', signal, pullId);
        if (state.noReviews) return [];
        return runs.filter((run) => run.pullId === pullId && statusOf(run) === 'done').map(reviewOfRun);
      },
    },
    starter: {
      startReview: async (pullId, agentId) => {
        await enter('startReview', never, pullId, agentId);
        const runId = runUuid(100 + starts++);
        // Listed newest first, as the API does it.
        runs.unshift({
          runId,
          pullId,
          agentId,
          startedAt: afterRanAt(clock.time),
          endsAt: clock.time + runLasts,
          end: 'done',
        });
        return { runId };
      },
    },
    pullIds: new Map(),
    ledger: createRunLedger(),
    clock,
    waitSeconds,
  };

  /** Holds the next call of `port` that no earlier gate holds. */
  function hold(port: PortName, { deaf = false }: { deaf?: boolean } = {}): Gate {
    let release!: () => void;
    let fail!: (error: Error) => void;
    const done = new Promise<void>((resolve, reject) => {
      release = resolve;
      fail = reject;
    });
    done.catch(() => {});
    held.push({ port, deaf, done });
    return { release, fail };
  }

  /** Starts a call and lets it go as far as it can without time passing. */
  async function track<T>(
    run: (signal: AbortSignal, report: (progress: ReviewRunProgress) => void) => Promise<unknown>,
  ): Promise<Pending<T>> {
    const controller = new AbortController();
    const stages: ReviewRunProgress['stage'][] = [];
    const call = {
      settled: false,
      value: undefined as T | undefined,
      error: undefined as unknown,
      endedAt: undefined as number | undefined,
      stages,
      abort: () => controller.abort(),
    };
    const end = (over: Partial<typeof call>): void => void Object.assign(call, over, { settled: true, endedAt: clock.time });
    run(controller.signal, (progress) => stages.push(progress.stage)).then(
      (value) => end({ value: value as T }),
      (error: unknown) => end({ error }),
    );
    await flush();
    return call;
  }

  /** A call of `runAgentOnPull`. */
  const start = (over: Partial<ReviewRunRequest> = {}, present?: Present): Promise<Pending> =>
    track((signal, report) =>
      present
        ? runWith(ports, { ...REQUEST, ...over }, signal, report, present)
        : runWith(ports, { ...REQUEST, ...over }, signal, report),
    );

  /** A call of `readFindings` in the same process, over the same ledger and cache. */
  const startFindings = (over: Partial<FindingsRequest> = {}): Promise<Pending<FindingsOutcome>> =>
    track((signal) => {
      const { agents, repositories, pulls, history, pullIds, ledger } = ports;
      return readFindings(
        { agents, repositories, pulls: { listPulls: pulls.listPulls }, history, pullIds, ledger, clock, waitSeconds },
        { repo: REQUEST.repo, pr: REQUEST.pr, ...over },
        signal,
      );
    });

  /** Lets `ms` pass, waking whatever is due on the way. */
  async function advance(ms: number): Promise<void> {
    const target = clock.time + ms;
    for (let step = 0; step < 5_000; step++) {
      await flush();
      const next = clock.next();
      if (next === undefined || next > target) break;
      clock.fireNext();
    }
    clock.time = target;
    await flush();
  }

  /** Runs the clock until all of these calls have ended. */
  async function finish(...pending: readonly Pending<unknown>[]): Promise<void> {
    for (let step = 0; step < 5_000; step++) {
      await flush();
      if (pending.every((one) => one.settled) || !clock.fireNext()) break;
    }
    for (const one of pending) expect(one.settled, 'a call neither ended nor waits on the clock').toBe(true);
  }

  /** One call to its end, with only the port calls made while it ran. */
  async function ask(over: Partial<ReviewRunRequest> = {}, present?: Present) {
    const first = calls.length;
    const call = await start(over, present);
    await finish(call);
    expect(clock.pending, 'sleeps left behind').toBe(0);
    const own = calls.slice(first);
    return {
      value: call.value,
      error: call.error,
      stages: call.stages,
      names: own.map((one) => one.port),
    };
  }

  const count = (port: PortName): number => calls.filter((one) => one.port === port).length;
  const posts = (): (readonly string[])[] => calls.filter((one) => one.port === 'startReview').map((one) => one.args);
  const runOf = (runId: string): StubRun => runs.find((run) => run.runId === runId)!;

  /** One call of `readFindings` to its end. */
  async function read(over: Partial<FindingsRequest> = {}) {
    const call = await startFindings(over);
    await finish(call);
    expect(clock.pending, 'sleeps left behind').toBe(0);
    return { value: call.value, error: call.error };
  }

  return {
    state,
    runs,
    calls,
    clock,
    hold,
    start,
    startFindings,
    advance,
    finish,
    ask,
    read,
    count,
    posts,
    runOf,
    ports,
  };
}
