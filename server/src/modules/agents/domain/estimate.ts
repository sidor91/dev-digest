/** A `done` studio run an estimate is based on: its duration and its cost, when known. */
export interface EstimateRun {
  duration_ms: number | null;
  cost_usd: number | null;
}

/** An agent's time and cost estimate; a null field has no basis among the runs used. */
export interface AgentEstimate {
  duration_ms: number | null;
  cost_usd: number | null;
  runs_used: number;
}

/** AC-42: an estimate is based on the agent's last 10 `done` studio runs. */
export const ESTIMATE_RUN_LIMIT = 10;

/**
 * The middle value of the list, or the mean of the two middle values of an
 * even count (AC-42); null for an empty list. The input is not reordered.
 */
export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

const known = (values: readonly (number | null)[]): number[] =>
  values.filter((value): value is number => value !== null);

/**
 * AC-42, AC-43: the estimate from an agent's `done` studio runs, newest first.
 * Only the first 10 count. Time is the median duration and cost the median of
 * the known costs among them; no run gives no estimate (null), and no known
 * cost gives a time estimate without a cost.
 */
export function agentEstimate(runs: readonly EstimateRun[]): AgentEstimate | null {
  const used = runs.slice(0, ESTIMATE_RUN_LIMIT);
  if (used.length === 0) return null;
  return {
    duration_ms: median(known(used.map((run) => run.duration_ms))),
    cost_usd: median(known(used.map((run) => run.cost_usd))),
    runs_used: used.length,
  };
}
