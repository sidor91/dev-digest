import { Failure, type FailureKind } from './failures.js';
import type { Clock, ReviewHistory, ReviewRecord, RunRecord, RunStatus } from './ports.js';

const POLL_MS = 3_000;
const MAX_PREPARATION_MS = 75_000;
const PREPARATION_SHARE = 0.75;
/** What a call may take beyond its wait, so that a read begun in time can end. */
const CEILING_MARGIN_MS = 10_000;

/** A poll that fails like this says nothing about the run, so polling goes on. */
const TOLERATED: ReadonlySet<FailureKind> = new Set(['unavailable', 'no_response', 'server_error', 'rate_limited']);

/** Clock times by which the parts of one call must be over. */
export interface TimeBudget {
  /** For the reads that lead to the pull request. */
  readonly preparationEnd: number;
  /** For waiting for a run. */
  readonly waitEnd: number;
  /** For any read. */
  readonly ceiling: number;
}

/** Counted from `now`, the entry of the call. */
export function timeBudget(now: number, waitSeconds: number): TimeBudget {
  const wait = waitSeconds * 1_000;
  return {
    preparationEnd: now + Math.min(MAX_PREPARATION_MS, PREPARATION_SHARE * wait),
    waitEnd: now + wait,
    ceiling: now + wait + CEILING_MARGIN_MS,
  };
}

/**
 * Runs `work` with a signal that aborts when the caller's does, or at the clock
 * time `end`. Running out of time is a failure of the kind `expiry`.
 *
 * For reads only. After `end` it replaces whatever `work` rejected with, which
 * for a write would hide that a run may have started.
 *
 * The signals are linked by hand, and not with AbortSignal.any: on Node 22.14 a
 * timeout inside a combined signal can be garbage-collected and then never fires.
 */
export async function within<T>(
  clock: Clock,
  end: number,
  caller: AbortSignal,
  expiry: FailureKind,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  caller.throwIfAborted();
  const left = end - clock.now();
  if (left <= 0) throw new Failure(expiry);

  const limited = new AbortController();
  const timer = new AbortController();
  let expired = false;
  const onAbort = (): void => limited.abort();
  caller.addEventListener('abort', onAbort);
  clock.sleep(left, timer.signal).then(
    () => {
      expired = true;
      limited.abort();
    },
    // The work ended first.
    () => {},
  );
  try {
    return await work(limited.signal);
  } catch (error) {
    throw expired ? new Failure(expiry) : error;
  } finally {
    timer.abort();
    caller.removeEventListener('abort', onAbort);
  }
}

/**
 * The review of a run that has finished, or nothing while it has not. A run that
 * ended in another way, or without its review, is a failure.
 */
export function reviewOf(run: RunRecord, reviews: readonly ReviewRecord[]): ReviewRecord | undefined {
  switch (run.status) {
    case 'failed':
      throw new Failure('run_failed');
    case 'cancelled':
      throw new Failure('run_cancelled');
    case 'done': {
      const review = reviews.find((record) => record.kind === 'review' && record.runId === run.runId);
      if (!review) throw new Failure('review_deleted');
      return review;
    }
    // A status this server does not know must not be read as finished.
    case 'running':
    case 'unknown':
      return undefined;
  }
}

export interface FinishedRun {
  readonly run: RunRecord;
  readonly review: ReviewRecord;
}

export interface PolledRun {
  readonly pullId: string;
  readonly runId: string;
  /** What was last seen of it. */
  readonly status: RunStatus;
}

/**
 * Reads the run every few seconds until it has finished, or until the wait is
 * over. Then it returns nothing if the last read showed the run as running, and
 * fails with `status_unknown` otherwise. It never cancels the run. With `atOnce`
 * the first read does not wait, for a run that may have finished long ago.
 */
export async function pollRun(
  ports: { readonly history: ReviewHistory; readonly clock: Clock },
  { pullId, runId, status }: PolledRun,
  { waitEnd, ceiling }: TimeBudget,
  signal: AbortSignal,
  { atOnce = false }: { readonly atOnce?: boolean } = {},
): Promise<FinishedRun | undefined> {
  const read = <T>(work: (limited: AbortSignal) => Promise<T>): Promise<T> =>
    within(ports.clock, ceiling, signal, 'no_response', work);
  let running = status === 'running';
  let pause = atOnce ? 0 : POLL_MS;
  for (;;) {
    if (pause > 0) {
      const left = waitEnd - ports.clock.now();
      await ports.clock.sleep(Math.max(0, Math.min(pause, left)), signal);
      // No further read fits before the end of the wait.
      if (pause >= left) break;
    }
    pause = POLL_MS;
    try {
      const runs = await read((limited) => ports.history.listRuns(pullId, limited));
      const run = runs.find((record) => record.runId === runId);
      // A run is listed from the moment it is started, so it has been deleted since.
      if (!run) throw new Failure('review_deleted');
      const reviews = run.status === 'done' ? await read((limited) => ports.history.listReviews(pullId, limited)) : [];
      const review = reviewOf(run, reviews);
      if (review) return { run, review };
      running = run.status === 'running';
    } catch (error) {
      if (!(error instanceof Failure && TOLERATED.has(error.kind))) throw error;
      running = false;
      if (error.kind === 'rate_limited') {
        pause = Math.max(POLL_MS, (error.details?.retryAfterSeconds ?? 0) * 1_000);
      }
    }
  }
  if (running) return undefined;
  throw new Failure('status_unknown', { runId });
}
