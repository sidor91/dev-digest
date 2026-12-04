import { defectName, Failure, type FailureKind } from './failures.js';
import type {
  AgentDirectory,
  AgentRecord,
  Clock,
  PullDirectory,
  PullIdCache,
  RepositoryDirectory,
  ReviewHistory,
  ReviewRecord,
  ReviewStarter,
} from './ports.js';
import { withPullId } from './resolve.js';
import { type FinishedRun, type PolledRun, pollRun, type TimeBudget, timeBudget, within } from './waiting.js';

const WAITING_REPORT_MS = 10_000;

export interface ReviewRunPorts {
  readonly agents: AgentDirectory;
  readonly repositories: RepositoryDirectory;
  readonly pulls: PullDirectory;
  readonly history: ReviewHistory;
  readonly starter: ReviewStarter;
  readonly pullIds: PullIdCache;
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

export type ReviewRunOutcome =
  | { readonly status: 'running'; readonly runId: string }
  | {
      readonly status: 'done';
      readonly runId: string;
      readonly review: ReviewRecord;
      readonly agentName: string;
      readonly blockers: number | null;
      readonly requestedHeadSha: string;
    };

/** `runAgentOnPull` with its ports bound. A tool gets this, and so never the starter. */
export type ReviewRun = (
  request: ReviewRunRequest,
  signal: AbortSignal,
  report: (progress: ReviewRunProgress) => void,
) => Promise<ReviewRunOutcome>;

/** How a started run can end without a result. Each says what to do about it. */
const RUN_ENDINGS: ReadonlySet<FailureKind> = new Set(['run_failed', 'run_cancelled', 'review_deleted']);

/**
 * Starts one paid review of a pull request and waits for it. It asks for at most
 * one run per call, and never asks again after a failure. Once a run has been
 * started, a failure names it or says how it ended.
 *
 * `report` hears where the call is. It cannot change what the call does, and it
 * is not called after the call has ended.
 */
export async function runAgentOnPull(
  ports: ReviewRunPorts,
  { repo, pr, agent }: ReviewRunRequest,
  signal: AbortSignal,
  report: (progress: ReviewRunProgress) => void = () => {},
): Promise<ReviewRunOutcome> {
  const entered = ports.clock.now();
  const budget = timeBudget(entered, ports.waitSeconds);
  const tell = harmless(report);
  tell({ stage: 'preparing' });
  const reads = preparationReads(ports, budget.preparationEnd, signal);
  const listed = await enabledAgent(reads.agents, agent, signal);

  // Only reads in here, because `withPullId` can run this twice. The single pull
  // request read is what notices that a cached id is gone, before anything is started.
  const resolution = { ...reads, pullIds: ports.pullIds };
  const { pullId, headSha } = await withPullId(resolution, repo, pr, signal, async (pullId) => {
    const { headSha } = await reads.pulls.getPull(pullId);
    return { pullId, headSha };
  });

  // The one write. Keep it outside any helper that can repeat it or replace its error.
  const { runId } = await ports.starter.startReview(pullId, listed.id);

  tell({ stage: 'started' });

  // The run is listed as soon as it has been started, so it counts as running.
  const finished = await reportingWait(ports.clock, entered, tell, () =>
    followRun(ports, { pullId, runId, status: 'running' }, budget, signal),
  );
  if (!finished) return { status: 'running', runId };

  const { run, review } = finished;
  return {
    status: 'done',
    runId,
    review,
    agentName: review.agentName ?? run.agentName ?? listed.name,
    blockers: run.blockers,
    requestedHeadSha: headSha,
  };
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

/**
 * The read ports as they are used before the POST. Each read has to be over by
 * `end`, or the call gives up and starts nothing. The reads are stopped by the
 * caller's `signal` too, so they take no signal of their own: every caller of
 * theirs would pass this same one.
 */
function preparationReads({ agents, repositories, pulls, clock }: ReviewRunPorts, end: number, signal: AbortSignal) {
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
  };
}

/**
 * `pollRun` for a run that this call has started. The run is paid for, so a
 * failure to read it must not lead the caller to start another one: it becomes
 * `status_unknown` with the id of the run. A cancelled call stays an abort.
 */
async function followRun(
  { history, clock }: Pick<ReviewRunPorts, 'history' | 'clock'>,
  run: PolledRun,
  budget: TimeBudget,
  signal: AbortSignal,
): Promise<FinishedRun | undefined> {
  try {
    return await pollRun({ history, clock }, run, budget, signal);
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof Failure && RUN_ENDINGS.has(error.kind)) throw error;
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
