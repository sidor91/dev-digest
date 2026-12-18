/** Totals of a multi-run (spec AC-20, AC-21; plan assumptions A5 to A7). */
import type { AgentRunStatus } from './takes.js';

/** The stored values of one remaining agent run of the multi-run, in multi-run order. */
export interface TotalsRun {
  status: AgentRunStatus;
  tokens_in: number | null;
  tokens_out: number | null;
  cost_usd: number | null;
  /** When the run reached a terminal status. */
  finished_at: Date | null;
  /**
   * Set by the runner when it saves the run's result and usage. A run
   * cancelled while running has none until its runner saves the in-flight
   * model call; a run cancelled while queued gets 0 with the cancel.
   */
  duration_ms: number | null;
  /** Number of `model_calls` entries in the run's trace. */
  model_call_count: number;
  /** The trace's PR Intent usage, when the trace has one. */
  intent: { cache_hit: boolean; cost_usd: number | null } | null;
}

export interface MultiRunTotals {
  in_progress: boolean;
  /** Null while in progress, or when no run has a finish time. */
  wall_time_ms: number | null;
  tokens_in: number;
  tokens_out: number;
  /** Null when no run cost and no Intent cost is known. */
  cost_usd: number | null;
  cost_partial: boolean;
}

/**
 * A cancelled run without a duration is still ending: its runner has not yet
 * saved the tokens and cost of the model call that was out at the cancel
 * (AC-16), so counting it would fix totals that leave that call out.
 */
function isEnded(run: TotalsRun): boolean {
  if (run.status === 'cancelled') return run.duration_ms !== null;
  return run.status !== 'queued' && run.status !== 'running';
}

/** A5: the run reached a model call when its trace has one, or it used input tokens. */
function reachedModelCall(run: TotalsRun): boolean {
  return run.model_call_count > 0 || (run.tokens_in ?? 0) > 0;
}

/** A6: the first paid (not cached, priced) Intent in multi-run order, counted once. */
function sharedIntentCost(runs: readonly TotalsRun[]): number | null {
  const paid = runs.find((run) => run.intent && !run.intent.cache_hit && run.intent.cost_usd !== null);
  return paid?.intent?.cost_usd ?? null;
}

/** A7: from the launch to the latest finish time. */
function wallTimeMs(launchedAt: Date, runs: readonly TotalsRun[]): number | null {
  const finishes = runs.flatMap((run) => (run.finished_at ? [run.finished_at.getTime()] : []));
  return finishes.length === 0 ? null : Math.max(...finishes) - launchedAt.getTime();
}

/**
 * Totals over the ended runs. While any run is queued, running, or cancelled
 * but still ending, the multi-run is in progress and has no wall time (AC-21).
 */
export function multiRunTotals(launchedAt: Date, runs: readonly TotalsRun[]): MultiRunTotals {
  const ended = runs.filter(isEnded);
  const in_progress = ended.length < runs.length;

  const knownCosts = ended.flatMap((run) => (run.cost_usd === null ? [] : [run.cost_usd]));
  const intentCost = sharedIntentCost(ended);
  if (intentCost !== null) knownCosts.push(intentCost);

  return {
    in_progress,
    wall_time_ms: in_progress ? null : wallTimeMs(launchedAt, ended),
    tokens_in: ended.reduce((sum, run) => sum + (run.tokens_in ?? 0), 0),
    tokens_out: ended.reduce((sum, run) => sum + (run.tokens_out ?? 0), 0),
    cost_usd: knownCosts.length === 0 ? null : knownCosts.reduce((sum, cost) => sum + cost, 0),
    cost_partial: ended.some((run) => run.cost_usd === null && reachedModelCall(run)),
  };
}
