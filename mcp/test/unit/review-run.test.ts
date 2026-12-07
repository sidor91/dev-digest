/**
 * The main path of `runAgentOnPull` with stub ports and a clock that the test
 * drives. Expected values come from plan sections 4.2, 5 and 6 and criteria C3
 * and C19. Times are milliseconds from the start of the call.
 */
import { describe, expect, it } from 'vitest';
import { Failure, type FailureKind } from '../../src/application/failures.js';
import type { AgentRecord, Clock, PullSnapshot, ReviewRecord, RunRecord } from '../../src/application/ports.js';
import { type ReviewRunOutcome, type ReviewRunRequest, runAgentOnPull } from '../../src/application/review-run.js';
import { createRunLedger } from '../../src/application/run-ledger.js';
import { runUuid } from '../fixtures/history.js';
import { REPO_ID, reviewRecord, runRecord } from '../fixtures/reads.js';

/** Mixed case, so that a lower-cased or upper-cased id differs from the listed one. */
const AGENT_ID = 'AbCdEf12-3456-4abc-8def-ABCDEFabcdef';
const OFF_ID = 'dddddddd-0002-4ddd-8ddd-dddddddddddd';
const NEW_RUN = runUuid(100);
const NEXT_RUN = runUuid(101);
const OLD_RUN = runUuid(7);
const PULL = 'pull-482';
const HEAD = 'head-of-the-single-pull-request-read';

const agent = (over: Partial<AgentRecord> = {}): AgentRecord => ({
  id: AGENT_ID,
  name: 'Listed name',
  description: '',
  model: 'm',
  enabled: true,
  avgCostUsd: null,
  ...over,
});
const AGENTS = [agent({ id: OFF_ID, name: 'Off', enabled: false }), agent()];

const run = (runId: string, over: Partial<RunRecord> = {}): RunRecord => ({
  ...(runRecord as RunRecord),
  runId,
  agentName: 'Name on the run',
  status: 'done',
  blockers: 2,
  ...over,
});
const review = (runId: string, over: Partial<ReviewRecord> = {}): ReviewRecord => ({
  ...(reviewRecord as ReviewRecord),
  runId,
  agentName: 'Name on the review',
  ...over,
});

interface Sleeper {
  readonly at: number;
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
}

interface Script {
  readonly agents?: readonly AgentRecord[];
  /** The id that the pull request list gives, read by read. The last one repeats. */
  readonly listed?: readonly string[];
  /** Ids for which the single pull request read fails. Read at the time of the call. */
  readonly gone?: Map<string, Failure>;
  /** What the POST fails with. Read at the time of the call. */
  startFails?: Failure;
  /** The status of the new run, read by read after the POST. The last one repeats. */
  readonly polls?: readonly RunRecord['status'][];
  /** Fields of the new run. */
  readonly run?: Partial<RunRecord>;
  readonly reviews?: readonly ReviewRecord[];
}

interface Call {
  readonly port: string;
  readonly args: readonly string[];
  readonly at: number;
}

function stubs(script: Script = {}) {
  const clock = new FakeClock();
  const calls: Call[] = [];
  const polls = script.polls ?? ['running', 'done'];
  const listed = script.listed ?? [PULL];
  const started: string[] = [];
  let lists = 0;
  let reads = 0;
  const record = (port: string, ...args: string[]) => void calls.push({ port, args, at: clock.time });

  const ports = {
    agents: {
      listAgents: async () => {
        record('listAgents');
        return script.agents ?? AGENTS;
      },
    },
    repositories: {
      listRepos: async () => {
        record('listRepos');
        return [{ id: REPO_ID, owner: 'acme', name: 'payments-api' }];
      },
    },
    pulls: {
      listPulls: async (repoId: string) => {
        record('listPulls', repoId);
        const id = listed[Math.min(lists++, listed.length - 1)]!;
        return [
          { id: 'pull-48', number: 48 },
          { id, number: 482 },
        ];
      },
      getPull: async (pullId: string): Promise<PullSnapshot> => {
        record('getPull', pullId);
        const failure = script.gone?.get(pullId);
        if (failure) throw failure;
        return { id: pullId, number: 482, headSha: HEAD, commits: [] };
      },
    },
    history: {
      listRuns: async (pullId: string) => {
        record('listRuns', pullId);
        const old = run(OLD_RUN, { blockers: 9, agentName: 'Name on the old run' });
        const current = started.at(-1);
        // Nothing is active before the POST, so there is no run to join.
        if (current === undefined) return [old];
        const status = polls[Math.min(reads++, polls.length - 1)]!;
        return [old, run(current, { status, ...script.run })];
      },
      listReviews: async (pullId: string) => {
        record('listReviews', pullId);
        return script.reviews ?? [review(NEW_RUN), review(NEXT_RUN)];
      },
    },
    starter: {
      startReview: async (pullId: string, agentId: string) => {
        record('startReview', pullId, agentId);
        if (script.startFails) throw script.startFails;
        const runId = [NEW_RUN, NEXT_RUN][started.length]!;
        started.push(runId);
        reads = 0;
        return { runId };
      },
    },
    pullIds: new Map<string, string>(),
    ledger: createRunLedger(),
    clock,
    waitSeconds: 100,
  };
  return { ports, clock, calls };
}

type Stubs = ReturnType<typeof stubs>;

const REQUEST: ReviewRunRequest = { repo: 'acme/payments-api', pr: 482, agent: AGENT_ID };

/** One call to its end, with only its own port calls. It must leave no sleep behind. */
async function ask(stub: Stubs, over: Partial<ReviewRunRequest> = {}) {
  const first = stub.calls.length;
  const from = stub.clock.time;
  let settled: { value?: ReviewRunOutcome; error?: unknown } | undefined;
  runAgentOnPull(stub.ports, { ...REQUEST, ...over }, new AbortController().signal).then(
    (value) => (settled = { value }),
    (error: unknown) => (settled = { error }),
  );
  for (let step = 0; step < 500 && settled === undefined; step++) {
    await new Promise((resolve) => setImmediate(resolve));
    if (settled === undefined && !stub.clock.fireNext()) break;
  }
  expect(settled, 'the call neither ended nor waits on the clock').toBeDefined();
  expect(stub.clock.pending, 'sleeps left behind').toBe(0);

  const calls = stub.calls.slice(first).map((one) => ({ ...one, at: one.at - from }));
  const names = calls.map((one) => one.port);
  const argsOf = (port: string) => calls.filter((one) => one.port === port).map((one) => one.args);
  const timesOf = (port: string) => calls.filter((one) => one.port === port).map((one) => one.at);
  return { ...settled!, calls, names, argsOf, timesOf };
}

function expectKind(error: unknown, kind: FailureKind): void {
  expect(error).toBeInstanceOf(Failure);
  expect((error as Failure).kind).toBe(kind);
}

const FIRST_CALL = [
  'listAgents',
  'listRepos',
  'listPulls',
  'getPull',
  'listRuns',
  'startReview',
  'listRuns',
  'listRuns',
  'listReviews',
];
const CACHED_CALL = FIRST_CALL.filter((name) => name !== 'listRepos' && name !== 'listPulls');

describe('runAgentOnPull before it starts a run', () => {
  it.each<[string, Partial<ReviewRunRequest>, FailureKind]>([
    ['an agent that is not listed', { agent: 'eeeeeeee-0000-4eee-8eee-eeeeeeeeeeee' }, 'agent_not_found'],
    ['a disabled agent', { agent: OFF_ID }, 'agent_disabled'],
    ['a disabled agent asked for in upper case', { agent: OFF_ID.toUpperCase() }, 'agent_disabled'],
  ])('refuses %s after reading the agents only', async (_name, over, kind) => {
    const { error, names } = await ask(stubs(), over);
    expectKind(error, kind);
    expect(names).toEqual(['listAgents']);
  });

  it('refuses a pull request that is not in the list, and starts nothing', async () => {
    const { error, names } = await ask(stubs(), { pr: 4 });
    expectKind(error, 'pull_not_found');
    expect(names).toEqual(['listAgents', 'listRepos', 'listPulls']);
  });

  it('starts nothing when the single pull request read fails', async () => {
    const failure = new Failure('server_error');
    const { error, names } = await ask(stubs({ gone: new Map([[PULL, failure]]) }));
    expect(error).toBe(failure);
    expect(names).toEqual(['listAgents', 'listRepos', 'listPulls', 'getPull']);
  });
});

describe('runAgentOnPull on the main path', () => {
  it('reads the agents and the pull request, starts one run, then polls it every 3 s', async () => {
    const stub = stubs({ polls: ['running', 'running', 'done'] });
    const { value, names, argsOf, timesOf } = await ask(stub);
    expect(value).toMatchObject({ status: 'done', runId: NEW_RUN });
    expect(names).toEqual([
      'listAgents',
      'listRepos',
      'listPulls',
      'getPull',
      'listRuns',
      'startReview',
      'listRuns',
      'listRuns',
      'listRuns',
      'listReviews',
    ]);
    expect(argsOf('listPulls')).toEqual([[REPO_ID]]);
    expect(argsOf('getPull')).toEqual([[PULL]]);
    expect(argsOf('startReview')).toEqual([[PULL, AGENT_ID]]);
    expect(argsOf('listRuns')).toEqual([[PULL], [PULL], [PULL], [PULL]]);
    expect(argsOf('listReviews')).toEqual([[PULL]]);
    expect(timesOf('startReview')).toEqual([0]);
    expect(timesOf('listRuns')).toEqual([0, 3000, 6000, 9000]);
    expect(timesOf('listReviews')).toEqual([9000]);
  });

  it('waits 3 s before the first read even when the run is done by then', async () => {
    const { value, timesOf } = await ask(stubs({ polls: ['done'] }));
    expect(value).toMatchObject({ status: 'done', runId: NEW_RUN });
    expect(timesOf('listRuns')).toEqual([0, 3000]);
  });

  it.each([AGENT_ID.toLowerCase(), AGENT_ID.toUpperCase()])(
    'matches the agent id %s without regard to case, and starts it as the API lists it',
    async (asked) => {
      const { value, argsOf } = await ask(stubs(), { agent: asked });
      expect(value).toMatchObject({ status: 'done' });
      expect(argsOf('startReview')).toEqual([[PULL, AGENT_ID]]);
    },
  );

  it('with a cached id reads neither repositories nor the pull list, but still the pull request', async () => {
    const stub = stubs();
    expect((await ask(stub)).names).toEqual(FIRST_CALL);
    const second = await ask(stub);
    expect(second.value).toMatchObject({ status: 'done', runId: NEXT_RUN });
    expect(second.names).toEqual(CACHED_CALL);
    expect(second.argsOf('getPull')).toEqual([[PULL]]);
  });

  it('resolves a cached id again when the pull request is gone, and starts one run', async () => {
    const gone = new Map<string, Failure>();
    const stub = stubs({ listed: [PULL, 'pull-new'], gone });
    await ask(stub);
    gone.set(PULL, new Failure('pull_not_found'));
    const second = await ask(stub);
    expect(second.value).toMatchObject({ status: 'done', runId: NEXT_RUN });
    expect(second.names).toEqual([
      'listAgents',
      'getPull',
      'listRepos',
      'listPulls',
      'getPull',
      'listRuns',
      'startReview',
      'listRuns',
      'listRuns',
      'listReviews',
    ]);
    expect(second.argsOf('getPull')).toEqual([[PULL], ['pull-new']]);
    expect(second.argsOf('startReview')).toEqual([['pull-new', AGENT_ID]]);
    expect(second.argsOf('listRuns')).toEqual([['pull-new'], ['pull-new'], ['pull-new']]);
    expect(second.argsOf('listReviews')).toEqual([['pull-new']]);
  });

  it('resolves a cached id once only, and starts nothing when the new one is gone too', async () => {
    const gone = new Map<string, Failure>();
    const stub = stubs({ listed: [PULL, 'pull-new'], gone });
    await ask(stub);
    gone.set(PULL, new Failure('pull_not_found')).set('pull-new', new Failure('pull_not_found'));
    const second = await ask(stub);
    expectKind(second.error, 'pull_not_found');
    expect(second.names).toEqual(['listAgents', 'getPull', 'listRepos', 'listPulls', 'getPull']);
  });
});

describe('runAgentOnPull when the POST fails', () => {
  const FAILURES: [FailureKind, Failure][] = [
    ['pull_not_found', new Failure('pull_not_found')],
    ['unavailable', new Failure('unavailable')],
    ['rate_limited', new Failure('rate_limited', { retryAfterSeconds: 7 })],
  ];

  it.each(FAILURES)('passes %s on unchanged, after one POST and no polling', async (_kind, failure) => {
    const { error, names, argsOf } = await ask(stubs({ startFails: failure }));
    expect(error).toBe(failure);
    expect(argsOf('startReview')).toHaveLength(1);
    expect(names).toEqual(['listAgents', 'listRepos', 'listPulls', 'getPull', 'listRuns', 'startReview']);
  });

  // The cached id is the case in which a retry of the resolution could send a second POST.
  it.each(FAILURES)('passes %s on unchanged with a cached id too, and sends no second POST', async (_kind, failure) => {
    const script: Script = { listed: [PULL, 'pull-new'] };
    const stub = stubs(script);
    await ask(stub);
    script.startFails = failure;
    const second = await ask(stub);
    expect(second.error).toBe(failure);
    expect(second.argsOf('startReview')).toEqual([[PULL, AGENT_ID]]);
    expect(second.names).toEqual(['listAgents', 'getPull', 'listRuns', 'startReview']);
  });

  // The one failure that leaves open whether a run was started: the runs are read once more.
  it.each([false, true])('on start_unknown reads the runs once and sends no second POST (cached id: %s)', async (cached) => {
    const script: Script = {};
    const stub = stubs(script);
    if (cached) await ask(stub);
    script.startFails = new Failure('start_unknown');
    const { error, names, argsOf } = await ask(stub);
    expectKind(error, 'start_unknown');
    expect(argsOf('startReview')).toEqual([[PULL, AGENT_ID]]);
    const before = cached ? ['listAgents', 'getPull'] : ['listAgents', 'listRepos', 'listPulls', 'getPull'];
    expect(names).toEqual([...before, 'listRuns', 'startReview', 'listRuns']);
  });
});

describe('runAgentOnPull result', () => {
  // A newer review of the same agent from another run, and another kind of this run, come first.
  const wanted = review(NEW_RUN, { createdAt: '2026-12-01T00:00:00.000Z' });
  const reviews = [
    review(OLD_RUN, { createdAt: '2026-12-03T00:00:00.000Z', summary: 'Other run.' }),
    review(NEW_RUN, { createdAt: '2026-12-04T00:00:00.000Z', kind: 'summary', summary: 'Other kind.' }),
    wanted,
  ];

  it('is the review of the started run and of the kind review, with the head and blockers', async () => {
    const { value } = await ask(stubs({ reviews }));
    expect(value).toStrictEqual({
      status: 'done',
      runId: NEW_RUN,
      reuse: 'none',
      review: wanted,
      agentName: 'Name on the review',
      blockers: 2,
      requestedHeadSha: HEAD,
    });
  });

  it.each<[string, string | null, string | null, string]>([
    ['the review', 'Name on the review', 'Name on the run', 'Name on the review'],
    ['the run when the review has none', null, 'Name on the run', 'Name on the run'],
    ['the listed agent when neither has one', null, null, 'Listed name'],
  ])('takes the agent name from %s', async (_name, onReview, onRun, expected) => {
    const stub = stubs({ run: { agentName: onRun }, reviews: [review(NEW_RUN, { agentName: onReview })] });
    const { value } = await ask(stub);
    expect(value).toMatchObject({ status: 'done', agentName: expected });
  });

  it('has blockers null when the run has none', async () => {
    const { value } = await ask(stubs({ run: { blockers: null } }));
    expect(value).toMatchObject({ status: 'done', blockers: null });
  });
});
