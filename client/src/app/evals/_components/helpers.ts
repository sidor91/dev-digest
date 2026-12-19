/* helpers.ts — display rules shared by the Eval Dashboard and the agent dashboard
   (SPEC-2026-12-13-eval-pipeline, AC-59, AC-61). */
import type { EvalRun } from "@devdigest/shared/contracts/eval";
import { formatRate, runRates } from "@/components/evals/helpers";

export interface RunMetricsView {
  recall: string;
  precision: string;
  grounding: string;
}

/** EP AC-59: a run's recall, precision and grounding pass rate (`runRates`) as whole
    percentages; a dash for a null rate, a run that has not succeeded, or no run (EP AC-37, AC-39). */
export function runMetrics(run: EvalRun | null): RunMetricsView {
  const { recall, precision, grounding } = runRates(run);
  return {
    recall: formatRate(recall),
    precision: formatRate(precision),
    grounding: formatRate(grounding),
  };
}

/** The values a sparkline draws, in start order: null rates are left out, and a single value is
    repeated so it shows as a flat line. Empty when there is nothing to draw. */
export function sparklineValues(trend: readonly (number | null)[]): number[] {
  const values = trend.filter((value): value is number => value !== null);
  return values.length === 1 ? [values[0]!, values[0]!] : values;
}
