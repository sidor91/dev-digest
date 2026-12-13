import type { RunMetrics } from './scoring.js';

/** The failure reason of a run whose case-trials all errored (AC-33). */
export const NO_CASE_SCORED = 'No case could be scored';

export interface RunCost {
  /** The sum of the known case-trial costs; null when no cost is known. */
  cost_usd: number | null;
  /** True when some case-trial's cost is unknown (AC-43). */
  cost_partial: boolean;
}

/** AC-43: a run's cost is the sum of its case-trial costs, marked partial when any is unknown. */
export function runCost(costs: readonly (number | null)[]): RunCost {
  const known = costs.filter((cost): cost is number => cost !== null);
  return {
    cost_usd: known.length === 0 ? null : known.reduce((total, cost) => total + cost, 0),
    cost_partial: known.length < costs.length,
  };
}

export type RunEnd = { status: 'succeeded'; failure_reason: null } | { status: 'failed'; failure_reason: string };

/** AC-33: a run with case-trials succeeds when at least one was scored. */
export function runEnd(metrics: RunMetrics): RunEnd {
  return metrics.case_trials_scored > 0
    ? { status: 'succeeded', failure_reason: null }
    : { status: 'failed', failure_reason: NO_CASE_SCORED };
}
