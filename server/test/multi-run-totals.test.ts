import { describe, expect, it } from 'vitest';
import { multiRunTotals, type TotalsRun } from '../src/modules/reviews/domain/multi-run/index.js';

const LAUNCHED_AT = new Date('2026-01-01T00:00:00Z');

/** A done run 10 s after launch with known usage; each test overrides what it needs. */
function run(overrides: Partial<TotalsRun> = {}): TotalsRun {
  return {
    status: 'done',
    tokens_in: 1000,
    tokens_out: 100,
    cost_usd: 0.01,
    finished_at: new Date('2026-01-01T00:00:10Z'),
    duration_ms: 9_000,
    model_call_count: 1,
    intent: null,
    ...overrides,
  };
}

/** A run that never reached a model call: no tokens, no model call, no cost; an ended one was saved with 0 ms. */
function notStarted(status: TotalsRun['status']): TotalsRun {
  const waiting = status === 'queued' || status === 'running';
  return run({ status, tokens_in: 0, tokens_out: 0, cost_usd: null, model_call_count: 0, finished_at: null, duration_ms: waiting ? null : 0 });
}

describe('multiRunTotals when every run has ended (AC-20)', () => {
  it('reports the wall time from the launch to the end of the last run and sums tokens and costs', () => {
    const totals = multiRunTotals(LAUNCHED_AT, [
      run({ finished_at: new Date('2026-01-01T00:00:10Z'), tokens_in: 1000, tokens_out: 100, cost_usd: 0.01 }),
      run({ finished_at: new Date('2026-01-01T00:00:42Z'), tokens_in: 2000, tokens_out: 300, cost_usd: 0.02 }),
      run({ status: 'failed', finished_at: new Date('2026-01-01T00:00:05Z'), tokens_in: 500, tokens_out: 0, cost_usd: 0.005 }),
    ]);
    // Not in progress; wall time ends at the last run (42 s); tokens and known costs add up, failed runs included.
    expect(totals).toMatchObject({ in_progress: false, wall_time_ms: 42_000, tokens_in: 3500, tokens_out: 400, cost_partial: false });
    expect(totals.cost_usd).toBeCloseTo(0.035, 10);
  });

  it('adds the shared PR Intent cost once, from the first run in multi-run order that paid for it', () => {
    const totals = multiRunTotals(LAUNCHED_AT, [
      run({ cost_usd: 0.01, intent: { cache_hit: true, cost_usd: 0.5 } }),
      run({ cost_usd: 0.01, intent: { cache_hit: false, cost_usd: null } }),
      run({ cost_usd: 0.01, intent: { cache_hit: false, cost_usd: 0.003 } }),
      run({ cost_usd: 0.01, intent: { cache_hit: false, cost_usd: 0.004 } }),
    ]);
    // A cached or unpriced Intent is skipped; the first paid Intent (0.003) is counted once.
    expect(totals.cost_usd).toBeCloseTo(0.043, 10);
  });

  it('adds nothing for a cached Intent', () => {
    const totals = multiRunTotals(LAUNCHED_AT, [run({ cost_usd: 0.01, intent: { cache_hit: true, cost_usd: 0.5 } })]);
    // A cache hit cost nothing in this launch.
    expect(totals.cost_usd).toBeCloseTo(0.01, 10);
  });

  it('marks the cost partial when a run that reached a model call has an unknown cost', () => {
    const totals = multiRunTotals(LAUNCHED_AT, [run({ cost_usd: 0.01 }), run({ cost_usd: null, tokens_in: 800 })]);
    // The unknown cost is left out of the sum and flagged as partial.
    expect(totals).toMatchObject({ cost_partial: true, tokens_in: 1800 });
    expect(totals.cost_usd).toBeCloseTo(0.01, 10);
  });

  it('marks the cost partial when a run made a model call but reported no tokens', () => {
    const totals = multiRunTotals(LAUNCHED_AT, [
      run({ cost_usd: 0.01 }),
      run({ status: 'failed', cost_usd: null, tokens_in: 0, tokens_out: 0, model_call_count: 1 }),
    ]);
    // A model call in the trace counts as reaching a model call.
    expect(totals.cost_partial).toBe(true);
  });

  it('does not mark the cost partial for a run that never reached a model call', () => {
    const totals = multiRunTotals(LAUNCHED_AT, [run({ cost_usd: 0.01 }), notStarted('cancelled')]);
    // A run cancelled before it started adds no cost and leaves the total complete.
    expect(totals).toMatchObject({ cost_partial: false, wall_time_ms: 10_000 });
    expect(totals.cost_usd).toBeCloseTo(0.01, 10);
  });

  it('counts missing token values as zero', () => {
    const totals = multiRunTotals(LAUNCHED_AT, [run({ tokens_in: null, tokens_out: null }), run()]);
    // Null tokens add nothing.
    expect(totals).toMatchObject({ tokens_in: 1000, tokens_out: 100 });
  });

  it('reports no cost when no cost is known', () => {
    const totals = multiRunTotals(LAUNCHED_AT, [notStarted('failed'), notStarted('cancelled')]);
    // Nothing was paid or priced, so the total cost is unknown rather than a sum.
    expect(totals).toMatchObject({ in_progress: false, cost_usd: null, cost_partial: false, tokens_in: 0, tokens_out: 0 });
  });

  it('reports empty totals when the multi-run has no runs left', () => {
    // A multi-run whose agent runs were all deleted has nothing to total.
    expect(multiRunTotals(LAUNCHED_AT, [])).toEqual({
      in_progress: false,
      wall_time_ms: null,
      tokens_in: 0,
      tokens_out: 0,
      cost_usd: null,
      cost_partial: false,
    });
  });
});

describe('multiRunTotals while a run is queued or running (AC-21)', () => {
  it.each(['queued', 'running'] as const)('reports in progress with no wall time while a run is %s', (status) => {
    const totals = multiRunTotals(LAUNCHED_AT, [run(), notStarted(status)]);
    // The multi-run is in progress and has no wall time yet.
    expect(totals).toMatchObject({ in_progress: true, wall_time_ms: null });
  });

  it('totals the ended runs only', () => {
    const totals = multiRunTotals(LAUNCHED_AT, [
      run({ tokens_in: 1000, tokens_out: 100, cost_usd: 0.01 }),
      run({ status: 'running', tokens_in: 9000, tokens_out: 900, cost_usd: null, finished_at: null }),
    ]);
    // The running run's tokens and unknown cost are not counted yet, so nothing is partial.
    expect(totals).toMatchObject({ in_progress: true, tokens_in: 1000, tokens_out: 100, cost_partial: false });
    expect(totals.cost_usd).toBeCloseTo(0.01, 10);
  });

  it('takes the Intent cost from ended runs only', () => {
    const totals = multiRunTotals(LAUNCHED_AT, [
      run({ status: 'running', finished_at: null, cost_usd: null, intent: { cache_hit: false, cost_usd: 0.003 } }),
      run({ cost_usd: 0.01 }),
    ]);
    // Only ended runs count while the multi-run is in progress.
    expect(totals.cost_usd).toBeCloseTo(0.01, 10);
  });
});

describe('multiRunTotals after a running run is cancelled (AC-16, AC-21)', () => {
  /** Cancelled while running: the row is cancelled, but its runner has not saved the in-flight call yet. */
  const stillEnding = run({
    status: 'cancelled', tokens_in: null, tokens_out: null, cost_usd: null, model_call_count: 0,
    finished_at: new Date('2026-01-01T00:00:20Z'), duration_ms: null,
  });

  it('reports in progress with no wall time until the runner saves the cancelled run', () => {
    const totals = multiRunTotals(LAUNCHED_AT, [run({ tokens_in: 1000, tokens_out: 100, cost_usd: 0.01 }), stillEnding]);
    // The cancelled run's model call may still add tokens and cost, so the multi-run has not ended.
    expect(totals).toMatchObject({ in_progress: true, wall_time_ms: null, tokens_in: 1000, tokens_out: 100, cost_partial: false });
    expect(totals.cost_usd).toBeCloseTo(0.01, 10);
  });

  it('counts the cancelled run as ended once its runner saved its duration and usage', () => {
    const saved = run({ status: 'cancelled', tokens_in: 100, tokens_out: 50, cost_usd: 0.001, finished_at: new Date('2026-01-01T00:00:30Z'), duration_ms: 25_000 });
    const totals = multiRunTotals(LAUNCHED_AT, [run({ tokens_in: 1000, tokens_out: 100, cost_usd: 0.01 }), saved]);
    // The saved call is in the totals, and the wall time ends at the runner's write.
    expect(totals).toMatchObject({ in_progress: false, wall_time_ms: 30_000, tokens_in: 1100, tokens_out: 150 });
    expect(totals.cost_usd).toBeCloseTo(0.011, 10);
  });

  it('counts a run cancelled before it started as ended at once', () => {
    const totals = multiRunTotals(LAUNCHED_AT, [run(), { ...notStarted('cancelled'), finished_at: new Date('2026-01-01T00:00:05Z') }]);
    // A queued run that was cancelled never calls a model, so it ends with the cancel.
    expect(totals).toMatchObject({ in_progress: false, wall_time_ms: 10_000 });
  });
});
