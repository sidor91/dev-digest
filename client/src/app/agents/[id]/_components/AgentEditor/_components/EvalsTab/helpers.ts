/* helpers.ts — display rules of the agent editor's Evals tab (SPEC-2026-12-13-eval-pipeline,
   AC-19, AC-21, AC-22, AC-28, AC-29, AC-35, AC-57, AC-58, AC-67). */
import type {
  EvalCaseListItem,
  EvalCaseResult,
  EvalRun,
  EvalRunEstimate,
  EvalRunMetrics,
} from "@devdigest/shared/contracts/eval";
import {
  deltaTone,
  formatCost,
  formatPointsDelta,
  formatRate,
  passedLabel,
  type DeltaTone,
} from "@/components/evals/helpers";
import { isRunActive } from "@/lib/hooks/evals";
import { formatDuration, trialCounts } from "../../../../evals/_components/CaseEditor/helpers";

// ---- Metric cards (AC-57, AC-67) ----

export type MetricKey = "recall" | "precision" | "grounding" | "passed";

export type MetricChange = { kind: "new" } | { kind: "delta"; text: string; tone: DeltaTone };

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

/** AC-67: a change is shown only against a run of the same dataset and scoring rule versions. */
function isComparable(latest: EvalRun, previous: EvalRun): boolean {
  return (
    latest.dataset_version.number === previous.dataset_version.number &&
    latest.dataset_version.fingerprint === previous.dataset_version.fingerprint &&
    latest.scoring_rule_version === previous.scoring_rule_version
  );
}

function change(latest: number | null, previous: number | null): MetricChange {
  const delta = latest === null || previous === null ? null : latest - previous;
  return { kind: "delta", text: formatPointsDelta(delta), tone: deltaTone(delta, true) };
}

/** AC-57, AC-67: the latest finished run's recall, precision, grounding pass rate and passed
    case-trials, each with its change in whole points against the previous comparable run, or
    "New case set" without one. The passed case-trials change is that of the passed/scored ratio
    (plan A4). */
export function metricCards(latest: EvalRun, previous: EvalRun | null): MetricCardView[] {
  const comparable = previous !== null && isComparable(latest, previous) ? previous : null;
  return RATES.map(({ key, rate }) => ({
    key,
    value: key === "passed" ? passedLabel(latest.metrics) : formatRate(rate(latest.metrics)),
    change: comparable
      ? change(rate(latest.metrics), rate(comparable.metrics))
      : { kind: "new" as const },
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

// ---- Starting a run (AC-28, AC-29, AC-35) ----

/** AC-29, AC-35: the agent's queued or running run, shown with its progress; an agent has at
    most one. Null while the runs load or when none is active. */
export function activeRun(runs: readonly EvalRun[] | undefined): EvalRun | null {
  return runs?.find(isRunActive) ?? null;
}

export type RunBlocker = "no_cases" | "run_active";

/** Why "Run evals" is disabled: no cases (AC-28, "Add an eval case first") wins over an active
    run (AC-29); null when a run can start. */
export function runBlocker(caseCount: number, active: EvalRun | null): RunBlocker | null {
  if (caseCount === 0) return "no_cases";
  return active ? "run_active" : null;
}

// ---- Run confirmation (AC-22) ----

export type EstimateCost =
  { kind: "unavailable" } | { kind: "cost"; text: string; partial: boolean };

/** AC-22: the estimated cost of the run, "Estimate unavailable" without one, and "partial" when
    some agents of "Run all agents" have no estimate. */
export function estimateCost(estimate: EvalRunEstimate): EstimateCost {
  const usd = estimate.estimated_cost_usd;
  if (usd === null) return { kind: "unavailable" };
  return { kind: "cost", text: formatCost(usd), partial: estimate.estimate_partial };
}

// ---- Row trial run (AC-21) ----

export interface TrialRowView {
  outcome: "passed" | "failed" | "errored";
  expected: number;
  got: number;
  duration: string;
  cost: string;
  error: string | null;
}

function trialOutcome(result: EvalCaseResult): TrialRowView["outcome"] {
  if (result.status === "errored") return "errored";
  return result.pass ? "passed" : "failed";
}

/** AC-21: a row's trial result: passed, failed or errored (with its reason), "expected N, got M"
    as the case editor counts them (plan A3), the duration and the cost. */
export function trialRowView(result: EvalCaseResult): TrialRowView {
  return {
    outcome: trialOutcome(result),
    ...trialCounts(result),
    duration: formatDuration(result.duration_ms),
    cost: formatCost(result.cost_usd),
    error: result.error,
  };
}
