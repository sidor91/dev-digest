/* helpers.ts — display rules of an agent's eval dashboard (SPEC-2026-12-13-eval-pipeline,
   AC-61..AC-67). The server picks the latest finished run, the previous comparable one, the
   banner and the trend points; these rules decide how the page shows them. */
import type {
  EvalAgentDashboard,
  EvalDashboardAlert,
  EvalRunMetrics,
  EvalTrendPoint,
} from "@devdigest/shared/contracts/eval";
import {
  datasetLabel,
  deltaTone,
  formatCost,
  formatPointsDelta,
  formatRate,
  formatStartTime,
  versionLabel,
  type DeltaTone,
} from "@/components/evals/helpers";
import { DEFAULT_EVAL_PERIOD_DAYS, type EvalPeriodDays } from "@/lib/hooks/evals";
import { sparklineValues } from "../helpers";
import type { DashboardMetric } from "../metricColors";

// ---- The URL (AC-61) ----

/** AC-61: the periods the filter offers, in days. */
export const PERIODS: readonly EvalPeriodDays[] = [7, 30, 90];

/** AC-61: the period of `?days=`; anything but 7, 30 or 90 is the default 30 days. */
export function periodOf(param: string | null): EvalPeriodDays {
  return PERIODS.find((days) => String(days) === param) ?? DEFAULT_EVAL_PERIOD_DAYS;
}

/** AC-61: the dashboard of `agentId` for `days`, keeping the other search parameters. */
export function dashboardHref(agentId: string, search: URLSearchParams, days: number): string {
  const params = new URLSearchParams(search);
  params.set("days", String(days));
  return `/evals/${encodeURIComponent(agentId)}?${params.toString()}`;
}

// ---- Metric cards (AC-61, AC-67) ----

export type MetricChange = { kind: "new" } | { kind: "delta"; text: string; tone: DeltaTone };

export interface MetricCardView {
  key: DashboardMetric;
  value: string;
  change: MetricChange;
  /** The metric's values over the period's finished runs, for the card's sparkline. */
  trend: number[];
}

const METRICS: {
  key: DashboardMetric;
  ofRun: (metrics: EvalRunMetrics) => number | null;
  ofPoint: (point: EvalTrendPoint) => number | null;
}[] = [
  { key: "recall", ofRun: (m) => m.recall, ofPoint: (p) => p.recall },
  { key: "precision", ofRun: (m) => m.precision, ofPoint: (p) => p.precision },
  {
    key: "grounding",
    ofRun: (m) => m.grounding_pass_rate,
    ofPoint: (p) => p.grounding_pass_rate,
  },
];

function change(latest: number | null, previous: number | null): MetricChange {
  const delta = latest === null || previous === null ? null : latest - previous;
  return { kind: "delta", text: formatPointsDelta(delta), tone: deltaTone(delta, true) };
}

/** AC-61, AC-67: the latest finished run's recall, precision and grounding pass rate, each with
    its change in whole points against the previous run with the same dataset and scoring rule
    versions (the server's `previous_comparable`), or "New case set" without one; null without a
    finished run. */
export function metricCardViews(board: EvalAgentDashboard): MetricCardView[] | null {
  const { latest, previous_comparable: previous, trend } = board;
  if (!latest) return null;
  return METRICS.map(({ key, ofRun, ofPoint }) => ({
    key,
    value: formatRate(ofRun(latest.metrics)),
    change: previous ? change(ofRun(latest.metrics), ofRun(previous.metrics)) : { kind: "new" },
    trend: sparklineValues(trend.map(ofPoint)),
  }));
}

// ---- Banner (AC-62, AC-63) ----

export type BannerView =
  | { kind: "drop"; drops: { metric: DashboardMetric; points: number }[]; version: number }
  | { kind: "failed"; reason: string };

const ALERT_METRIC: Record<
  Extract<EvalDashboardAlert, { kind: "drop" }>["drops"][number]["metric"],
  DashboardMetric
> = { recall: "recall", precision: "precision", grounding_pass_rate: "grounding" };

/** AC-62: each metric that dropped with its drop in points and the agent version; AC-63: the
    failure reason of a failed latest run; null without an alert. */
export function bannerView(alert: EvalDashboardAlert | null): BannerView | null {
  if (!alert) return null;
  if (alert.kind === "failed") return { kind: "failed", reason: alert.reason };
  return {
    kind: "drop",
    drops: alert.drops.map((drop) => ({ metric: ALERT_METRIC[drop.metric], points: drop.points })),
    version: alert.agent_version,
  };
}

// ---- Subtitle ----

export interface PeriodSummary {
  runs: number;
  caseSet: { label: string; cases: number } | null;
}

/** Spec "Deviations from the designs": the run count in the period, with the dataset version
    label and case count of the newest run (or of the latest finished run before the period). */
export function periodSummary(board: EvalAgentDashboard): PeriodSummary {
  const newest = board.runs[0] ?? board.latest;
  return {
    runs: board.runs.length,
    caseSet: newest
      ? { label: datasetLabel(newest.dataset_version), cases: newest.case_count }
      : null,
  };
}

// ---- Trends chart (AC-64..AC-66) ----

export interface TrendRow {
  index: number;
  recall: number | null;
  precision: number | null;
  grounding: number | null;
}

/** AC-64: one row per finished run of the period in start order; a null metric stays null, so
    the chart draws a gap. */
export function trendRows(trend: readonly EvalTrendPoint[]): TrendRow[] {
  return trend.map((point, index) => ({
    index,
    recall: point.recall,
    precision: point.precision,
    grounding: point.grounding_pass_rate,
  }));
}

/** The versions that decide whether two points are comparable (AC-51, AC-52, AC-66). */
function versionKey(point: EvalTrendPoint): string {
  const { number, fingerprint } = point.dataset_version;
  return `${number}\n${fingerprint}\n${point.scoring_rule_version}`;
}

/** AC-66: the indexes of the points whose dataset or scoring rule version differs from the point
    before. */
export function versionMarkers(trend: readonly EvalTrendPoint[]): number[] {
  return trend.flatMap((point, index) => {
    const before = trend[index - 1];
    return before && versionKey(before) !== versionKey(point) ? [index] : [];
  });
}

/** AC-66: true when the period has more than one dataset version or scoring rule version. */
export function hasMixedVersions(trend: readonly EvalTrendPoint[]): boolean {
  return new Set(trend.map(versionKey)).size > 1;
}

export interface TrendPointFacts {
  startedAt: string;
  model: string;
  version: string;
  skillsChanged: boolean;
  dataset: string;
  cost: string;
  trials: number;
}

/** AC-65: what the tooltip of a point shows: start time, model, agent version (with the asterisk
    of AC-47), dataset version label, cost and trial count. */
export function trendPointFacts(point: EvalTrendPoint, timeZone?: string): TrendPointFacts {
  const skillsChanged = point.skills_changed_since_same_version;
  return {
    startedAt: formatStartTime(point.started_at, timeZone),
    model: point.model,
    version: versionLabel({
      config: { agent_version: point.agent_version },
      skills_changed_since_same_version: skillsChanged,
    }),
    skillsChanged,
    dataset: datasetLabel(point.dataset_version),
    cost: formatCost(point.cost_usd),
    trials: point.trials,
  };
}
