import { describe, expect, it } from 'vitest';
import { failedRunCost } from '../src/modules/eval/domain/run-outcome.js';

/**
 * The cost of a run that ended without finishing every case-trial
 * (SPEC-2026-12-13-eval-pipeline AC-43): what was stored is what was spent.
 */
describe('failedRunCost', () => {
  it.each([
    // [name, stored case-trial costs, case-trials the run planned, expected cost]
    ['nothing stored: no cost and nothing marked partial', [], 4, { cost_usd: null, cost_partial: false }],
    ['all stored with known costs: the sum, not partial', [0.01, 0.02], 2, { cost_usd: 0.03, cost_partial: false }],
    ['some case-trials not stored: the sum, partial', [0.01, 0.02], 4, { cost_usd: 0.03, cost_partial: true }],
    ['one stored cost unknown: the sum of the known ones, partial', [0.01, null], 2, { cost_usd: 0.01, cost_partial: true }],
    ['every stored cost unknown: no cost, partial', [null, null], 2, { cost_usd: null, cost_partial: true }],
    ['a zero cost is a known cost', [0, 0], 2, { cost_usd: 0, cost_partial: false }],
  ] as const)('%s', (_name, costs, expected, cost) => {
    // The run's cost is the sum of the known stored costs, partial when any is unknown or a case-trial is missing.
    expect(failedRunCost(costs, expected)).toEqual(cost);
  });
});
