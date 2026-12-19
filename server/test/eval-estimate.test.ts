import { describe, expect, it } from 'vitest';
import { estimateRun, meanCaseTrialCost } from '../src/modules/eval/domain/estimate.js';

/**
 * AC-22 (SPEC-2026-12-13-eval-pipeline): the cost estimate a run confirmation
 * shows is the number of reviews (cases × trials, summed over the agents)
 * times the mean cost per scored case-trial of the agent's latest finished
 * run with a known cost. An agent with no such run has no estimate; the
 * "Run all agents" total is partial when some agents have none.
 */

describe('mean cost per scored case-trial', () => {
  it('averages the known costs of the scored case-trials', () => {
    const mean = meanCaseTrialCost([
      { status: 'scored', cost_usd: 0.001 },
      { status: 'scored', cost_usd: 0.003 },
    ]);

    // Two scored case-trials of $0.001 and $0.003 cost $0.002 each on average.
    expect(mean).toBeCloseTo(0.002, 10);
  });

  it('leaves out scored case-trials with an unknown cost and errored case-trials', () => {
    const mean = meanCaseTrialCost([
      { status: 'scored', cost_usd: 0.004 },
      { status: 'scored', cost_usd: null },
      { status: 'errored', cost_usd: null },
      { status: 'errored', cost_usd: 0.5 },
    ]);

    // Only the one scored case-trial with a known cost counts.
    expect(mean).toBeCloseTo(0.004, 10);
  });

  it('has no mean when no scored case-trial has a known cost', () => {
    // No known cost of a scored case-trial gives no mean.
    expect(meanCaseTrialCost([{ status: 'scored', cost_usd: null }, { status: 'errored', cost_usd: 0.1 }])).toBeNull();
  });

  it('has no mean for no case-trials', () => {
    // An empty run gives no mean.
    expect(meanCaseTrialCost([])).toBeNull();
  });

  it('counts a scored case-trial that cost nothing', () => {
    // A known cost of $0 is a known cost.
    expect(meanCaseTrialCost([{ status: 'scored', cost_usd: 0 }, { status: 'scored', cost_usd: 0.002 }])).toBeCloseTo(0.001, 10);
  });
});

describe('run estimate', () => {
  it('multiplies cases by trials, and the reviews by the mean cost, for one agent', () => {
    const estimate = estimateRun([{ cases: 8, mean_cost_usd: 0.0005 }], 3);

    // 8 cases × 3 trials make 24 reviews at $0.0005 each.
    expect(estimate).toEqual({ trials: 3, reviews: 24, estimated_cost_usd: expect.closeTo(0.012, 10), estimate_partial: false });
  });

  it('shows no cost, not partial, for an agent without a finished run with a known cost', () => {
    // Without a basis the estimate is unavailable; the reviews are still counted.
    expect(estimateRun([{ cases: 2, mean_cost_usd: null }], 5)).toEqual({
      trials: 5,
      reviews: 10,
      estimated_cost_usd: null,
      estimate_partial: false,
    });
  });

  it('sums reviews and costs over the agents when every agent has an estimate', () => {
    const estimate = estimateRun(
      [
        { cases: 2, mean_cost_usd: 0.001 },
        { cases: 3, mean_cost_usd: 0.002 },
      ],
      2,
    );

    // 4 reviews at $0.001 plus 6 at $0.002.
    expect(estimate).toEqual({ trials: 2, reviews: 10, estimated_cost_usd: expect.closeTo(0.016, 10), estimate_partial: false });
  });

  it('marks the total partial when some agents have no estimate, and sums the others', () => {
    const estimate = estimateRun(
      [
        { cases: 2, mean_cost_usd: 0.001 },
        { cases: 4, mean_cost_usd: null },
      ],
      1,
    );

    // All six reviews are counted; the cost covers only the agent with an estimate and is partial.
    expect(estimate).toEqual({ trials: 1, reviews: 6, estimated_cost_usd: expect.closeTo(0.002, 10), estimate_partial: true });
  });

  it('shows no total when no agent has an estimate', () => {
    // With no estimate at all, the total is unavailable rather than partial.
    expect(
      estimateRun(
        [
          { cases: 1, mean_cost_usd: null },
          { cases: 1, mean_cost_usd: null },
        ],
        1,
      ),
    ).toEqual({ trials: 1, reviews: 2, estimated_cost_usd: null, estimate_partial: false });
  });

  it('estimates nothing for no agents', () => {
    // No agent to run makes no reviews and has no estimate.
    expect(estimateRun([], 2)).toEqual({ trials: 2, reviews: 0, estimated_cost_usd: null, estimate_partial: false });
  });

  it('estimates $0 for an agent without cases whose cost is known', () => {
    // No reviews cost nothing.
    expect(estimateRun([{ cases: 0, mean_cost_usd: 0.001 }], 1)).toEqual({
      trials: 1,
      reviews: 0,
      estimated_cost_usd: 0,
      estimate_partial: false,
    });
  });
});
