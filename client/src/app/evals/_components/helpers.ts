/* helpers.ts — display rules shared by the Eval Dashboard and the agent dashboard
   (SPEC-2026-12-13-eval-pipeline, AC-59, AC-61). */
import type { EvalRun } from "@devdigest/shared/contracts/eval";
import { formatRate, passedLabel } from "@/components/evals/helpers";

export interface RunRates {
  recall: number | null;
  precision: number | null;
  grounding: number | null;
}

export interface RunMetricsView {
  recall: string;
  precision: string;
  grounding: string;
}

const NO_RATES: RunRates = { recall: null, precision: null, grounding: null };

/** Metrics come from succeeded runs only: a queued, running or failed run measured nothing to show
    (EP AC-62..AC-64, user decision for T18). */
function isSucceeded(run: EvalRun | null): run is EvalRun {
  return run?.status === "succeeded";
}

/** EP AC-59: a run's recall, precision and grounding pass rate; null for a run that has not
    succeeded, or for no run. */
export function runRates(run: EvalRun | null): RunRates {
  if (!isSucceeded(run)) return NO_RATES;
  const { recall, precision, grounding_pass_rate: grounding } = run.metrics;
  return { recall, precision, grounding };
}

/** EP AC-59: the same rates as whole percentages; a dash for a null rate, a run that has not
    succeeded, or no run (EP AC-37, AC-39). */
export function runMetrics(run: EvalRun | null): RunMetricsView {
  const { recall, precision, grounding } = runRates(run);
  return {
    recall: formatRate(recall),
    precision: formatRate(precision),
    grounding: formatRate(grounding),
  };
}

/** EP AC-46, AC-59: the passed case-trials of a succeeded run, for example 17/20; a dash for a
    run that has not succeeded. */
export function passedText(run: EvalRun): string {
  return isSucceeded(run) ? passedLabel(run.metrics) : "—";
}

/** The values a sparkline draws, in start order: null rates are left out, and a single value is
    repeated so it shows as a flat line. Empty when there is nothing to draw. */
export function sparklineValues(trend: readonly (number | null)[]): number[] {
  const values = trend.filter((value): value is number => value !== null);
  return values.length === 1 ? [values[0]!, values[0]!] : values;
}
