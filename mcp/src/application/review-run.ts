import { activeRunToJoin, firstNewRun } from './active-run.js';
import { defectName, Failure, isRunEnding } from './failures.js';
import type {
  AgentDirectory,
  AgentRecord,
  Clock,
  PullDirectory,
  PullIdCache,
  PullSnapshot,
  RepositoryDirectory,
  ReviewHistory,
  ReviewRecord,
  ReviewStarter,
  RunRecord,
  RunStatus,
} from './ports.js';
import { withPullId } from './resolve.js';
import type { RunLedger } from './run-ledger.js';
import { type FinishedRun, type PolledRun, pollRun, type TimeBudget, timeBudget, within } from './waiting.js';

const WAITING_REPORT_MS = 10_000;

export interface ReviewRunPorts {
  readonly agents: AgentDirectory;
  readonly repositories: RepositoryDirectory;
  readonly pulls: PullDirectory;
  readonly history: ReviewHistory;
  readonly starter: ReviewStarter;
  readonly pullIds: PullIdCache;
  readonly ledger: RunLedger;
  readonly clock: Clock;
  readonly waitSeconds: number;
}

export interface ReviewRunRequest {
  readonly repo: string;
  readonly pr: number;
  readonly agent: string;
}

export type ReviewRunProgress =
  | { readonly stage: 'preparing' }
  | { readonly stage: 'started' }
  /** `seconds` since the call began. */
  | { readonly stage: 'waiting'; readonly seconds: number };

/**
 * Where the run of a call comes from: `none` it started the run, `active` it
 * joined one that was running, `recovered` it gives again the result of a run
 * that this process had started.
 */
export type Reuse = 'none' | 'active' | 'recovered';

interface FollowedRun {
  readonly runId: string;
  readonly reuse: Reuse;
  /** The head that the run was asked for. `null` for a joined run made elsewhere. */
  readonly requestedHeadSha: string | null;
  /** When the run began, as DevDigest has it. Only on a `recovered` one. */
  readonly startedAt?: string | null;
}

export type ReviewRunOutcome = FollowedRun &
  (
    | { readonly status: 'running' }
    | {
        readonly status: 'done';
        readonly review: ReviewRecord;
        readonly agentName: string;
        readonly blockers: number | null;
      }
  );

/** `runAgentOnPull` with its ports bound. A tool gets this, and so never the starter. */
export type ReviewRun = <T = ReviewRunOutcome>(
  request: ReviewRunRequest,
  signal: AbortSignal,
  report: (progress: ReviewRunProgress) => void,
  present?: (outcome: ReviewRunOutcome) => T,
) => Promise<T>;

/**
 * Waits for a paid review of a pull request. It takes an active run of the same
 * agent when there is one to join, else a run that this process started for this
 * head and whose result may not have arrived, and starts a new one otherwise. It
 * asks for at most one run per call, and never asks again after a failure. Calls
 * for the same pull request and agent look for a run and start it one at a time.
 * Once there is a run, a failure names it or says how it ended.
 *
 * When it is unknown whether the request started a run, the runs are read once
 * for a new one. If none is seen, calls that had begun by then do not ask either.
 *
 * `present` builds the reply, and its answer is the answer of the call. Only a
 * reply that was built, or a failure that says how the run ended, can count as
 * the delivery of the result.
 *
 * A cancel stops the reads and the waiting, but never a POST that was sent.
 *
 * `report` hears where the call is. It cannot change what the call does, and it
 * is not called after the call has ended.
 */
export async function runAgentOnPull<T = ReviewRunOutcome>(
  ports: ReviewRunPorts,
  { repo, pr, agent }: ReviewRunRequest,
  signal: AbortSignal,
  report: (progress: ReviewRunProgress) => void = () => {},
  // Without it the outcome is the reply, and `T` is its default.
  present: (outcome: ReviewRunOutcome) => T = (outcome) => outcome as T,
): Promise<T> {
  const entered = ports.clock.now();
  const budget = timeBudget(entered, ports.waitSeconds);
  const tell = harmless(report);
  tell({ stage: 'preparing' });
  const reads = preparationReads(ports, budget.preparationEnd, signal);
  const listed = await enabledAgent(reads.agents, agent, signal);

  // Only reads in here, because `withPullId` can run this twice. The single pull
  // request read is what notices that a cached id is gone, before anything is started.
  const resolution = { ...reads, pullIds: ports.pullIds };
  const { pullId, pull } = await withPullId(resolution, repo, pr, signal, async (pullId) => {
    const pull = await reads.pulls.getPull(pullId);
    return { pullId, pull };
  });

  const { followed, status } = await ports.ledger.inTurn(pullId, listed.id, reads.turn, () =>
    findOrStart(ports, reads, signal, {
      pullId,
      agentId: listed.id,
      pull,
      since: entered,
      ceiling: budget.ceiling,
    }),
  );
  const { runId, reuse } = followed;
  // A call cancelled during its POST ends here, with the run recorded.
  signal.throwIfAborted();

  if (reuse === 'none') tell({ stage: 'started' });

  const delivered = (): void => ports.ledger.markDelivered(runId, { entered, signal }, ports.clock.now());
  let finished: FinishedRun | undefined;
  try {
    finished = await reportingWait(ports.clock, entered, tell, () =>
      followRun(ports, { pullId, runId, status }, budget, signal, reuse === 'recovered'),
    );
  } catch (error) {
    if (isRunEnding(error)) delivered();
    throw error;
  }

  const outcome: ReviewRunOutcome = finished
    ? {
        status: 'done',
        ...followed,
        review: finished.review,
        agentName: finished.review.agentName ?? finished.run.agentName ?? listed.name,
        blockers: finished.run.blockers,
      }
    : { status: 'running', ...followed };
  let reply: T;
  try {
    reply = present(outcome);
  } catch (error) {
    // The run is paid for, so the failure has to name it.
    throw new Failure('status_unknown', { runId, defect: defectName(error) });
  }
  // A run that is still running has no result to deliver yet.
  if (finished) delivered();
  return reply;
}

interface Wanted {
  readonly pullId: string;
  readonly agentId: string;
  readonly pull: PullSnapshot;
  /** When the call began. */
  readonly since: number;
  /** The clock time by which any read of the call must be over. */
  readonly ceiling: number;
}

interface Found {
  readonly followed: FollowedRun;
  /** What is known of its status. */
  readonly status: RunStatus;
}

/**
 * The run that this call will wait for. It must have the turn of this pull request
 * and agent, so that no other call can start a run between the read and the POST.
 */
async function findOrStart(
  ports: ReviewRunPorts,
  reads: PreparationReads,
  signal: AbortSignal,
  wanted: Wanted,
): Promise<Found> {
  const { starter, ledger, clock } = ports;
  const { pullId, agentId, pull, since } = wanted;
  const { headSha } = pull;
  // A read that fails ends the call: without the runs nothing may be started.
  const runs = await reads.history.listRuns(pullId);
  adoptLostRun(ledger, clock, wanted, runs);

  const joined = activeRunToJoin(runs, agentId, pull, (runId) => ledger.startedRun(runId, clock.now()));
  if (joined) {
    return { followed: { runId: joined.runId, reuse: 'active', requestedHeadSha: joined.headSha }, status: 'running' };
  }

  const earlier = ledger.resultFor(pullId, agentId, headSha, since, clock.now());
  if (earlier) {
    const { runId } = earlier;
    // Not listed means deleted since, which following it finds out.
    const run = runs.find((record) => record.runId === runId);
    return {
      followed: { runId, reuse: 'recovered', requestedHeadSha: headSha, startedAt: run?.startedAt ?? null },
      status: run?.status ?? 'unknown',
    };
  }

  // Nothing that lets time pass may come between these checks and the POST.
  reads.stillPreparing();
  // A call that had begun while the outcome of a request was still open must not
  // ask beside it. The caller has not yet been told that a run may have started.
  const unseen = ledger.unknownStart(pullId, agentId, clock.now());
  if (unseen && unseen.at > since) throw new Failure('start_unknown');

  // The one write. Keep it outside any helper that can repeat it or replace its error.
  let runId: string;
  try {
    ({ runId } = await starter.startReview(pullId, agentId));
  } catch (error) {
    // Every other failure of the POST says that nothing was started.
    if (!(error instanceof Failure && error.kind === 'start_unknown')) throw error;
    return lookForLostRun(ports, signal, wanted, runs, error);
  }
  // Recorded before anything else can fail, because the run is paid for.
  ledger.recordStarted({ runId, pullId, agentId, headSha }, clock.now());
  // The run is listed as soon as it has been started, so it counts as running.
  return { followed: { runId, reuse: 'none', requestedHeadSha: headSha }, status: 'running' };
}

/**
 * Records as started here the first run that shows up after a request whose
 * outcome was unknown, which ends the memory of that request. A delivery noted
 * for the run stays with it, so a call that began after the delivery does not get
 * the result again, and no later run is taken in its place.
 */
function adoptLostRun(
  ledger: RunLedger,
  clock: ReviewRunPorts['clock'],
  { pullId, agentId }: Wanted,
  runs: readonly RunRecord[],
): void {
  const unknown = ledger.unknownStart(pullId, agentId, clock.now());
  if (!unknown) return;
  const found = firstNewRun(runs, agentId, unknown.runsBefore);
  if (found) ledger.recordStarted({ runId: found.runId, pullId, agentId, headSha: unknown.headSha }, clock.now());
}

/**
 * What became of a POST whose outcome is unknown. It reads the runs once, and
 * takes a run of the agent that was not there before for the one it started. If
 * none is seen, it remembers that and fails with `start_unknown`. It never asks
 * for a run.
 */
async function lookForLostRun(
  { history, ledger, clock }: ReviewRunPorts,
  signal: AbortSignal,
  { pullId, agentId, pull: { headSha }, ceiling }: Wanted,
  before: readonly RunRecord[],
  unknown: Failure,
): Promise<Found> {
  const runsBefore = new Set(before.map((run) => run.runId));
  let found: RunRecord | undefined;
  let defect: string | undefined;
  try {
    // A cancel does not stop this read: the id of a paid run is at stake.
    const runs = await within(clock, ceiling, new AbortController().signal, 'no_response', (limited) =>
      history.listRuns(pullId, limited),
    );
    found = firstNewRun(runs, agentId, runsBefore);
  } catch (error) {
    // However the read failed, the outcome of the POST stays unknown.
    defect = defectName(error);
  }
  if (!found) {
    ledger.recordUnknownStart(pullId, agentId, { headSha, runsBefore }, clock.now());
    signal.throwIfAborted();
    throw defect === undefined ? unknown : new Failure('start_unknown', { defect });
  }
  ledger.recordStarted({ runId: found.runId, pullId, agentId, headSha }, clock.now());
  return { followed: { runId: found.runId, reuse: 'none', requestedHeadSha: headSha }, status: found.status };
}

/** A report is only news, so one that throws changes nothing about the call. */
function harmless(report: (progress: ReviewRunProgress) => void): (progress: ReviewRunProgress) => void {
  return (progress) => {
    try {
      report(progress);
    } catch {
      // Nothing depends on it.
    }
  };
}

/** Does `work`, and until it ends reports every few seconds the time since `since`. */
async function reportingWait<T>(
  clock: Clock,
  since: number,
  report: (progress: ReviewRunProgress) => void,
  work: () => Promise<T>,
): Promise<T> {
  const ended = new AbortController();
  const repeat = async (): Promise<void> => {
    for (;;) {
      await clock.sleep(WAITING_REPORT_MS, ended.signal);
      // The sleep can be over just before the work is.
      if (ended.signal.aborted) return;
      report({ stage: 'waiting', seconds: Math.floor((clock.now() - since) / 1_000) });
    }
  };
  // Runs beside the work. Aborting its sleep rejects it, which ends it.
  repeat().catch(() => {});
  try {
    return await work();
  } finally {
    ended.abort();
  }
}

type PreparationReads = ReturnType<typeof preparationReads>;

/**
 * The read ports as they are used before the POST. Each read has to be over by
 * `end`, or the call gives up and starts nothing, and so does the wait for the
 * turn. The reads are stopped by the caller's `signal` too, so they take no
 * signal of their own: every caller of theirs would pass this same one.
 */
function preparationReads(
  { agents, repositories, pulls, history, clock }: ReviewRunPorts,
  end: number,
  signal: AbortSignal,
) {
  const gaveUp = (): Failure => new Failure('preparation_timeout', { beforeStart: true });
  const read = async <T>(work: (limited: AbortSignal) => Promise<T>): Promise<T> => {
    let value: T;
    try {
      value = await within(clock, end, signal, 'preparation_timeout', work);
    } catch (error) {
      // The failure of `within` does not say that nothing was started.
      throw error instanceof Failure && error.kind === 'preparation_timeout' ? gaveUp() : error;
    }
    // `within` passes on an answer that came too late, from a read that did not stop.
    if (clock.now() > end) throw gaveUp();
    return value;
  };
  return {
    agents: { listAgents: () => read((limited) => agents.listAgents(limited)) },
    repositories: { listRepos: () => read((limited) => repositories.listRepos(limited)) },
    pulls: {
      listPulls: (repoId: string) => read((limited) => pulls.listPulls(repoId, limited)),
      getPull: (pullId: string) => read((limited) => pulls.getPull(pullId, limited)),
    },
    history: { listRuns: (pullId: string) => read((limited) => history.listRuns(pullId, limited)) },
    turn: (turn: Promise<void>) => read((limited) => unlessAborted(turn, limited)),
    /** Throws when the caller has cancelled or the time to prepare is over. */
    stillPreparing: (): void => {
      signal.throwIfAborted();
      if (clock.now() > end) throw gaveUp();
    },
  };
}

/** `promise`, which must not reject, or a rejection as soon as `signal` aborts. */
function unlessAborted(promise: Promise<void>, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const onAbort = (): void => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    void promise.then(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    });
  });
}

/**
 * `pollRun` for the run of a call. The run is paid for, so a failure to read it
 * must not lead the caller to start another one: it becomes `status_unknown`
 * with the id of the run. A cancelled call stays an abort.
 */
async function followRun(
  { history, clock }: Pick<ReviewRunPorts, 'history' | 'clock'>,
  run: PolledRun,
  budget: TimeBudget,
  signal: AbortSignal,
  atOnce: boolean,
): Promise<FinishedRun | undefined> {
  try {
    return await pollRun({ history, clock }, run, budget, signal, { atOnce });
  } catch (error) {
    signal.throwIfAborted();
    if (isRunEnding(error)) throw error;
    throw new Failure('status_unknown', { runId: run.runId, defect: defectName(error) });
  }
}

/** The agent as DevDigest lists it. A caller may write its id in either case. */
async function enabledAgent(agents: AgentDirectory, id: string, signal: AbortSignal): Promise<AgentRecord> {
  const wanted = id.toLowerCase();
  const listed = (await agents.listAgents(signal)).find((record) => record.id.toLowerCase() === wanted);
  if (!listed) throw new Failure('agent_not_found');
  // DevDigest would run a disabled agent too, so it is refused here.
  if (!listed.enabled) throw new Failure('agent_disabled');
  return listed;
}
