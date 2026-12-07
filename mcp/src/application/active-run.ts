import type { CommitRecord, PullSnapshot, RunRecord } from './ports.js';
import type { StartedRun } from './run-ledger.js';

/** How much later than a run the head commit must be to prove the run older than it. */
const STALE_MARGIN_MS = 60_000;

export interface ActiveRun {
  readonly runId: string;
  /** The head that the run was asked for. `null` for a run made elsewhere, whose head is not known. */
  readonly headSha: string | null;
}

/**
 * The active run to wait for in place of starting another one, if there is one.
 * A run of this process is joined only on the head it was started for. A run
 * made elsewhere is joined unless the date of the head commit proves it older
 * than the head. Of each sort the latest one is taken, and a run of this process
 * goes first.
 */
export function activeRunToJoin(
  runs: readonly RunRecord[],
  agentId: string,
  { headSha, commits }: Pick<PullSnapshot, 'headSha' | 'commits'>,
  startedHere: (runId: string) => StartedRun | undefined,
): ActiveRun | undefined {
  const active = runs.filter((run) => run.agentId === agentId && run.status === 'running');

  const own = latest(active.filter((run) => startedHere(run.runId)?.headSha === headSha));
  if (own) return { runId: own.runId, headSha };

  // A run of this process on another head is not taken for one made elsewhere.
  const head = commits.find((commit) => commit.sha === headSha);
  const foreign = latest(active.filter((run) => !startedHere(run.runId) && !provenStale(run, head)));
  return foreign && { runId: foreign.runId, headSha: null };
}

/** The run of the agent that began first among those that were not there before. */
export function firstNewRun(
  runs: readonly RunRecord[],
  agentId: string,
  runsBefore: ReadonlySet<string>,
): RunRecord | undefined {
  const added = runs.filter((run) => run.agentId === agentId && !runsBefore.has(run.runId));
  return added.sort((a, b) => began(a) - began(b))[0];
}

/** Only both dates, far enough apart, are a proof. */
function provenStale(run: RunRecord, head: CommitRecord | undefined): boolean {
  // A missing or unreadable date is NaN, which is not later than anything.
  return time(head?.authoredAt) > time(run.startedAt) + STALE_MARGIN_MS;
}

/** The run that began last. */
function latest(runs: readonly RunRecord[]): RunRecord | undefined {
  return [...runs].sort((a, b) => began(b) - began(a))[0];
}

/** A run without a readable time counts as the oldest. */
function began(run: RunRecord): number {
  return time(run.startedAt) || 0;
}

function time(value: string | null | undefined): number {
  return Date.parse(value ?? '');
}
