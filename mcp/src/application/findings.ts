import { Failure, isRunEnding } from './failures.js';
import type {
  AgentDirectory,
  Clock,
  PullIdCache,
  PullList,
  RepositoryDirectory,
  ReviewHistory,
  ReviewRecord,
  RunRecord,
} from './ports.js';
import { withPullId } from './resolve.js';
import type { DeliveryMark } from './run-ledger.js';
import { pollRun, reviewOf, type TimeBudget, timeBudget, within } from './waiting.js';

export interface FindingsPorts {
  readonly agents: AgentDirectory;
  readonly repositories: RepositoryDirectory;
  readonly pulls: PullList;
  readonly history: ReviewHistory;
  readonly pullIds: PullIdCache;
  readonly ledger: DeliveryMark;
  readonly clock: Clock;
  readonly waitSeconds: number;
}

export interface FindingsRequest {
  readonly repo: string;
  readonly pr: number;
  readonly agent?: string;
  readonly runId?: string;
}

export type FindingsOutcome =
  | { readonly status: 'running'; readonly runId: string }
  | {
      readonly status: 'done';
      readonly review: ReviewRecord;
      readonly agentName: string | null;
      /** Of the review's run. `null` without one. */
      readonly blockers: number | null;
      readonly runningRunId?: string;
    };

/**
 * The saved review of the run `runId`, which it waits for while the run is
 * active, or without it the latest saved review of the pull request, with no
 * waiting. `agent` narrows both. It starts nothing and cancels nothing.
 *
 * `present` builds the reply, and its answer is the answer of the call. A reply
 * with the review of a run, or a failure that says how a run ended, can count as
 * the delivery of that run's result.
 */
export async function readFindings<T = FindingsOutcome>(
  ports: FindingsPorts,
  request: FindingsRequest,
  signal: AbortSignal,
  // Without it the outcome is the reply, and `T` is its default.
  present: (outcome: FindingsOutcome) => T = (outcome) => outcome as T,
): Promise<T> {
  const caller = { entered: ports.clock.now(), signal };
  const delivered = (runId: string): void => ports.ledger.markDelivered(runId, caller, ports.clock.now());
  try {
    const outcome = await find(ports, request, signal, caller.entered, delivered);
    const reply = present(outcome);
    // A `running_run_id` beside the review is not the result of that run.
    if (outcome.status === 'done' && outcome.review.runId !== null) delivered(outcome.review.runId);
    return reply;
  } catch (error) {
    // Whatever the abort interrupted, the caller gets one shape.
    if (signal.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
    throw error;
  }
}

async function find(
  ports: FindingsPorts,
  { repo, pr, agent, runId }: FindingsRequest,
  signal: AbortSignal,
  entered: number,
  /** Hears of a run when the failure of this call says how it ended. */
  ended: (runId: string) => void,
): Promise<FindingsOutcome> {
  const budget = timeBudget(entered, ports.waitSeconds);
  const prepare = <T>(work: (limited: AbortSignal) => Promise<T>): Promise<T> =>
    within(ports.clock, budget.preparationEnd, signal, 'preparation_timeout', work);
  const read = <T>(work: (limited: AbortSignal) => Promise<T>): Promise<T> =>
    within(ports.clock, budget.ceiling, signal, 'no_response', work);

  // A caller may write an id in either case. The API writes them in lower case.
  const agentId = agent?.toLowerCase();
  // A disabled agent is fine: its saved reviews can still be read.
  if (agentId !== undefined) {
    const agents = await prepare((limited) => ports.agents.listAgents(limited));
    if (!agents.some((record) => record.id === agentId)) throw new Failure('agent_not_found');
  }
  // The preparation limit also holds when a stale cached id is resolved again.
  const resolution = {
    repositories: { listRepos: () => prepare((limited) => ports.repositories.listRepos(limited)) },
    pulls: { listPulls: (repoId: string) => prepare((limited) => ports.pulls.listPulls(repoId, limited)) },
    pullIds: ports.pullIds,
  };
  // Nothing is judged in here but the pull request id: the runs of an id that is
  // gone are an empty list, and only the reviews say that it is gone.
  const { pullId, runs, reviews } = await withPullId(resolution, repo, pr, signal, async (pullId) => {
    // In this order, so that a run that finishes in between cannot hide its review.
    const runs = await read((limited) => ports.history.listRuns(pullId, limited));
    const reviews = await read((limited) => ports.history.listReviews(pullId, limited));
    return { pullId, runs, reviews };
  });

  if (runId === undefined) return latestOutcome(runs, reviews, agentId, ended);
  // Only this run answers, never another one.
  const wanted = runId.toLowerCase();
  const run = runs.find((record) => record.runId === wanted);
  if (!run) throw new Failure('run_not_in_pull');
  if (agentId !== undefined && run.agentId !== agentId) throw new Failure('run_of_other_agent');
  try {
    return await runOutcome(ports, pullId, run, reviews, budget, signal);
  } catch (error) {
    if (isRunEnding(error)) ended(run.runId);
    throw error;
  }
}

/** What became of `run`, waiting for it while it is active. */
async function runOutcome(
  ports: FindingsPorts,
  pullId: string,
  run: RunRecord,
  reviews: readonly ReviewRecord[],
  budget: TimeBudget,
  signal: AbortSignal,
): Promise<FindingsOutcome> {
  const review = reviewOf(run, reviews);
  if (review) return doneOutcome(review, run);
  const { runId, status } = run;
  const finished = await pollRun(ports, { pullId, runId, status }, budget, signal);
  return finished ? doneOutcome(finished.review, finished.run) : { status: 'running', runId };
}

/** The latest review, with any run that is still active beside it. */
function latestOutcome(
  runs: readonly RunRecord[],
  reviews: readonly ReviewRecord[],
  agentId: string | undefined,
  ended: (runId: string) => void,
): FindingsOutcome {
  // Only this kind of review is the result of a run.
  const saved = reviews.filter((record) => record.kind === 'review');
  const wanted = (record: { readonly agentId: string | null }): boolean =>
    agentId === undefined || record.agentId === agentId;
  const [review] = saved.filter(wanted).sort((a, b) => time(b.createdAt) - time(a.createdAt));
  const latestFirst = runs.filter(wanted).sort((a, b) => time(b.startedAt) - time(a.startedAt));
  // A run whose review is already saved has nothing more to give.
  const active = latestFirst.find((run) => run.status === 'running' && !saved.some(({ runId }) => runId === run.runId));

  if (review) {
    const run = runs.find((record) => record.runId === review.runId);
    return doneOutcome(review, run, active?.runId);
  }
  if (active) return { status: 'running', runId: active.runId };
  // Nothing to show. A last run that ended badly is named, so that it is not paid for again unawares.
  const [last] = latestFirst;
  if (last?.status === 'failed' || last?.status === 'cancelled') {
    ended(last.runId);
    throw new Failure(last.status === 'failed' ? 'run_failed' : 'run_cancelled');
  }
  throw new Failure(agentId === undefined ? 'no_review' : 'no_agent_review');
}

/** `run` is the run of the review, when it is listed. */
function doneOutcome(review: ReviewRecord, run: RunRecord | undefined, runningRunId?: string): FindingsOutcome {
  return {
    status: 'done',
    review,
    agentName: review.agentName ?? run?.agentName ?? null,
    blockers: run?.blockers ?? null,
    runningRunId,
  };
}

/** A missing time sorts as the oldest. */
function time(value: string | null): number {
  return value === null ? 0 : Date.parse(value);
}
