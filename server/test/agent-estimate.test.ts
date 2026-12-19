import { describe, expect, it } from 'vitest';
import {
  agentEstimate,
  ESTIMATE_RUN_LIMIT,
  median,
  type EstimateRun,
} from '../src/modules/agents/domain/estimate.js';

/**
 * AC-42, AC-43 (SPEC-2026-12-17-multi-agent-review): an agent's time estimate
 * is the median duration of its last 10 `done` studio runs, its cost estimate
 * the median cost of those of the 10 runs whose cost is known. The median of
 * an even count is the mean of the two middle values. No `done` run means no
 * estimate; no known cost means a time estimate without a cost.
 */

describe('median', () => {
  it('has no value for an empty list', () => {
    // A median of nothing is unknown.
    expect(median([])).toBeNull();
  });

  it('is the only value of a single-value list', () => {
    // One value is its own median.
    expect(median([7])).toBe(7);
  });

  it('is the middle value of an odd count, whatever the input order', () => {
    // 1, 3, 9 sorted puts 3 in the middle.
    expect(median([9, 1, 3])).toBe(3);
  });

  it('is the mean of the two middle values of an even count', () => {
    // 1, 3, 5, 100 sorted has 3 and 5 in the middle, so the median is 4.
    expect(median([100, 3, 1, 5])).toBe(4);
  });

  it('leaves the input list in its order', () => {
    const values = [9, 1, 3];
    median(values);
    // Computing the median does not sort the caller's list.
    expect(values).toEqual([9, 1, 3]);
  });
});

const run = (duration_ms: number | null, cost_usd: number | null): EstimateRun => ({ duration_ms, cost_usd });

describe('agent estimate', () => {
  it('is absent for an agent with no done run', () => {
    // AC-43: no `done` run gives "no estimate".
    expect(agentEstimate([])).toBeNull();
  });

  it('takes the median duration and the median known cost of the runs', () => {
    const estimate = agentEstimate([run(1000, 0.02), run(3000, null), run(2000, 0.04)]);

    // AC-42: time is the median of all three durations; cost the median of the
    // two known costs ($0.02 and $0.04), and all three runs are used.
    expect(estimate).toEqual({ duration_ms: 2000, cost_usd: 0.03, runs_used: 3 });
  });

  it('gives a time estimate without a cost when no run has a known cost', () => {
    // AC-43: no known cost among the runs leaves the cost out and keeps the time.
    expect(agentEstimate([run(1000, null), run(4000, null)])).toEqual({
      duration_ms: 2500,
      cost_usd: null,
      runs_used: 2,
    });
  });

  it('counts exactly 10 runs when given 10', () => {
    const runs = Array.from({ length: ESTIMATE_RUN_LIMIT }, (_, i) => run((i + 1) * 100, i + 1));

    // AC-42: all 10 runs count; 100..1000 ms has 500 and 600 in the middle.
    expect(agentEstimate(runs)).toEqual({ duration_ms: 550, cost_usd: 5.5, runs_used: 10 });
  });

  it('counts only the first 10 runs, newest first, when given 11', () => {
    const newest = Array.from({ length: ESTIMATE_RUN_LIMIT }, () => run(100, 1));
    const oldest = run(1_000_000, 1000);

    // AC-42: only the last 10 runs count, so the 11th (oldest) run changes nothing.
    expect(agentEstimate([...newest, oldest])).toEqual({ duration_ms: 100, cost_usd: 1, runs_used: 10 });
  });

  it('has no time estimate when no counted run has a duration', () => {
    // A run without a recorded duration adds nothing to the time median.
    expect(agentEstimate([run(null, 0.01)])).toEqual({ duration_ms: null, cost_usd: 0.01, runs_used: 1 });
  });
});
