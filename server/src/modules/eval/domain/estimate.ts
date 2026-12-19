/** A case-trial of the run an estimate is based on: its status and its cost, when known. */
export interface CostSample {
  status: 'scored' | 'errored';
  cost_usd: number | null;
}

/** One agent of an estimate: its case count and its mean cost per case-trial, null without a basis. */
export interface EstimateBasis {
  cases: number;
  mean_cost_usd: number | null;
}

export interface RunEstimate {
  trials: number;
  /** The reviews the run makes: cases × trials, summed over the agents. */
  reviews: number;
  /** Null when no agent has an estimate ("Estimate unavailable"). */
  estimated_cost_usd: number | null;
  /** True when the cost covers only some of the agents ("Run all agents"). */
  estimate_partial: boolean;
}

/**
 * AC-22: the mean cost per scored case-trial with a known cost. Errored
 * case-trials and unknown costs are left out; null when nothing is left.
 */
export function meanCaseTrialCost(samples: readonly CostSample[]): number | null {
  const known = samples.flatMap((sample) =>
    sample.status === 'scored' && sample.cost_usd !== null ? [sample.cost_usd] : [],
  );
  if (known.length === 0) return null;
  return known.reduce((total, cost) => total + cost, 0) / known.length;
}

/**
 * AC-22: reviews are cases × trials summed over the agents; the cost is each
 * agent's reviews times its mean cost per case-trial. Agents without a mean
 * add reviews but no cost and make a total of the others partial. With no
 * agent that has a mean, the estimate is unavailable (null) and not partial.
 */
export function estimateRun(bases: readonly EstimateBasis[], trials: number): RunEstimate {
  let reviews = 0;
  let cost: number | null = null;
  let missing = false;
  for (const basis of bases) {
    const agentReviews = basis.cases * trials;
    reviews += agentReviews;
    if (basis.mean_cost_usd === null) missing = true;
    else cost = (cost ?? 0) + agentReviews * basis.mean_cost_usd;
  }
  return { trials, reviews, estimated_cost_usd: cost, estimate_partial: cost !== null && missing };
}
