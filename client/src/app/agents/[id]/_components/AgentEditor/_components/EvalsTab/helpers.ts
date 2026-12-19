/* helpers.ts — display rules of the agent editor's Evals tab (SPEC-2026-12-13-eval-pipeline,
   AC-19, AC-21, AC-28, AC-29, AC-35, AC-57, AC-58, AC-67). */
import type { EvalCaseListItem, EvalRun, EvalRunMetrics } from "@devdigest/shared/contracts/eval";
import {
  formatRate,
  metricChange,
  passedLabel,
  type MetricChange,
} from "@/components/evals/helpers";

// ---- Metric cards (AC-57, AC-67) ----

export type MetricKey = "recall" | "precision" | "grounding" | "passed";

export interface MetricCardView {
  key: MetricKey;
  value: string;
  change: MetricChange;
}

/** Passed case-trials as a share of the scored ones; null when none was scored. */
function passedRatio(metrics: EvalRunMetrics): number | null {
  const { case_trials_passed: passed, case_trials_scored: scored } = metrics;
  return scored === 0 ? null : passed / scored;
}

const RATES: { key: MetricKey; rate: (metrics: EvalRunMetrics) => number | null }[] = [
  { key: "recall", rate: (metrics) => metrics.recall },
  { key: "precision", rate: (metrics) => metrics.precision },
  { key: "grounding", rate: (metrics) => metrics.grounding_pass_rate },
  { key: "passed", rate: passedRatio },
];

/** AC-57, AC-67: the latest finished run's recall, precision, grounding pass rate and passed
    case-trials, each with its change in whole points against the previous comparable run, or
    "New case set" without one. The passed case-trials change is that of the passed/scored ratio
    (plan A4). */
export function metricCards(latest: EvalRun, previous: EvalRun | null): MetricCardView[] {
  return RATES.map(({ key, rate }) => ({
    key,
    value: key === "passed" ? passedLabel(latest.metrics) : formatRate(rate(latest.metrics)),
    change: metricChange(latest, previous, rate),
  }));
}

// ---- Case rows (AC-57) ----

export interface ExpectationCounts {
  noFindings: boolean;
  mustFind: number;
  mustNotFlag: number;
}

/** AC-57: what a case expects, for its row summary: no findings at all, or the number of findings
    it must find and of ranges it must not flag. */
export function expectationCounts(item: EvalCaseListItem): ExpectationCounts {
  const count = (kind: string) => item.expectations.filter((row) => row.kind === kind).length;
  return {
    noFindings: item.expect_no_findings,
    mustFind: count("must_find"),
    mustNotFlag: count("must_not_flag"),
  };
}

export type CaseChip = { kind: "label"; text: string } | { kind: "noFindings" };

/** The row's chip (spec "Deviations from the designs"): the first expectation's stored severity
    and category, "expect no findings" for a case that expects none, or nothing. */
export function caseChip(item: EvalCaseListItem): CaseChip | null {
  if (item.expect_no_findings) return { kind: "noFindings" };
  const first = item.expectations[0];
  const parts = [first?.severity, first?.category].filter((part): part is string => !!part);
  return parts.length > 0 ? { kind: "label", text: parts.join(" · ") } : null;
}

/** Design-05 "3 / 5 passing": cases that passed in the latest finished run, out of all cases. */
export function passingCount(cases: readonly EvalCaseListItem[]): {
  passed: number;
  total: number;
} {
  const passed = cases.filter((item) => item.latest_result === "passed").length;
  return { passed, total: cases.length };
}
