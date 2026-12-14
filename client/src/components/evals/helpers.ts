/* helpers.ts — display rules of the shared eval views: run history, comparison window, Promote
   confirmation, run status, run confirmation and trial results (SPEC-2026-12-13-eval-pipeline,
   AC-20..AC-22, AC-35, AC-46..AC-56). */
import { diffLines } from "diff";
import type {
  EvalCaseResult,
  EvalComparison,
  EvalDatasetVersion,
  EvalRun,
  EvalRunConfig,
  EvalRunEstimate,
  EvalRunMetrics,
} from "@devdigest/shared/contracts/eval";
import { ApiError } from "../../lib/api";
import { evalFailureCode, isRunActive } from "../../lib/hooks/evals";

const MINUS = "−";

// ---- Run labels (AC-46, AC-47) ----

/** What the version label reads from a run; a trend point supplies the same facts. */
export interface VersionedRun {
  config: Pick<EvalRunConfig, "agent_version">;
  skills_changed_since_same_version: boolean;
}

/** AC-47: the agent version, with an asterisk when the run's skills differ from those of the
    previous run of the same agent version, for example `v7*`. */
export function versionLabel(run: VersionedRun): string {
  const star = run.skills_changed_since_same_version ? "*" : "";
  return `v${run.config.agent_version}${star}`;
}

/** AC-45: "v<number> · ds-<first 6 characters of the fingerprint>". */
export function datasetLabel(version: EvalDatasetVersion): string {
  return `v${version.number} · ds-${version.fingerprint.slice(0, 6)}`;
}

/** A rate or rate difference in whole percentage points. Scaling first to six decimals keeps
    0.825 at 82.5 (not 82.4999…), and `|| 0` turns -0 into 0. */
function toPoints(value: number): number {
  return Math.round(Number((value * 100).toFixed(6))) || 0;
}

/** A rate as a whole percentage; a null rate (its denominator was 0) is "—". */
export function formatRate(rate: number | null): string {
  return rate === null ? "—" : `${toPoints(rate)}%`;
}

/** A cost in US dollars; a cost under one cent keeps four decimals, an unknown cost is "—". */
export function formatCost(usd: number | null): string {
  if (usd === null) return "—";
  return `$${usd > 0 && usd < 0.01 ? usd.toFixed(4) : usd.toFixed(2)}`;
}

/** AC-43: a run's cost, marked "(partial)" when a case-trial's cost is unknown. */
export function formatRunCost(run: Pick<EvalRun, "cost_usd" | "cost_partial">): string {
  const cost = formatCost(run.cost_usd);
  return run.cost_usd !== null && run.cost_partial ? `${cost} (partial)` : cost;
}

/** AC-46: passed case-trials out of the scored ones, for example 17/20. */
export function passedLabel(metrics: EvalRunMetrics): string {
  return `${metrics.case_trials_passed}/${metrics.case_trials_scored}`;
}

// ---- Metrics of succeeded runs (EP AC-59, AC-62..AC-64) ----

export interface RunRates {
  recall: number | null;
  precision: number | null;
  grounding: number | null;
}

const NO_RATES: RunRates = { recall: null, precision: null, grounding: null };

/** Metrics come from succeeded runs only: a queued, running or failed run measured nothing to show
    (EP AC-62..AC-64, user decision for T18). */
export function isSucceeded(run: Pick<EvalRun, "status"> | null): boolean {
  return run?.status === "succeeded";
}

/** EP AC-46, AC-59: a run's recall, precision and grounding pass rate; null for a run that has not
    succeeded, or for no run. */
export function runRates(run: EvalRun | null): RunRates {
  if (run === null || !isSucceeded(run)) return NO_RATES;
  const { recall, precision, grounding_pass_rate: grounding } = run.metrics;
  return { recall, precision, grounding };
}

/** EP AC-46, AC-59: the passed case-trials of a succeeded run, for example 17/20; a dash for a
    run that has not succeeded. */
export function passedText(run: EvalRun): string {
  return isSucceeded(run) ? passedLabel(run.metrics) : "—";
}

/** AC-32: the number of errored case-trials a run shows; null when none errored. */
export function erroredCount(metrics: Pick<EvalRunMetrics, "case_trials_errored">): number | null {
  return metrics.case_trials_errored > 0 ? metrics.case_trials_errored : null;
}

/** AC-46: the start time as "YYYY-MM-DD HH:mm" in `timeZone` (the browser's when omitted). */
export function formatStartTime(iso: string, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(iso));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")}`;
}

// ---- Selection (AC-48) ----

/** AC-48: Compare is enabled only with exactly two selected runs. */
export function canCompare(selectedCount: number): boolean {
  return selectedCount === 2;
}

/** Adds the run to the selection, or removes it when it is already selected. */
export function toggleSelection(selected: readonly string[], id: string): string[] {
  return selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id];
}

// ---- Comparison (AC-49..AC-52) ----

function signed(magnitude: string, negative: boolean, zero: boolean): string {
  if (zero) return magnitude;
  return `${negative ? MINUS : "+"}${magnitude}`;
}

/** AC-49: a raw rate difference in whole points, for example "+4 pts" or "−2 pts"; null is "—". */
export function formatPointsDelta(delta: number | null): string {
  if (delta === null) return "—";
  const points = toPoints(delta);
  const unit = Math.abs(points) === 1 ? "pt" : "pts";
  return `${signed(String(Math.abs(points)), points < 0, points === 0)} ${unit}`;
}

/** AC-49: the difference in invalid citations as a signed count. */
export function formatCountDelta(delta: number): string {
  return signed(String(Math.abs(delta)), delta < 0, delta === 0);
}

/** AC-49: the cost difference in the cost format with a sign; unknown is "—". */
export function formatCostDelta(delta: number | null): string {
  if (delta === null) return "—";
  return signed(formatCost(Math.abs(delta)), delta < 0, delta === 0);
}

/** AC-49: the rate changes between the compared runs; unknown unless both runs succeeded, because
    metrics come from succeeded runs only. */
export function rateDeltas(comparison: Pick<EvalComparison, "base" | "head" | "deltas">): RunRates {
  if (!isSucceeded(comparison.base) || !isSucceeded(comparison.head)) return NO_RATES;
  const { recall, precision, grounding_pass_rate: grounding } = comparison.deltas;
  return { recall, precision, grounding };
}

export type DeltaTone = "good" | "bad" | "neutral";

// ---- Metric cards (AC-67) ----

export type MetricChange = { kind: "new" } | { kind: "delta"; text: string; tone: DeltaTone };

type VersionedResult = Pick<EvalRun, "dataset_version" | "scoring_rule_version">;

/** AC-67: two runs are comparable when they used the same dataset and scoring rule versions. */
function isComparable(latest: VersionedResult, previous: VersionedResult): boolean {
  return (
    latest.dataset_version.number === previous.dataset_version.number &&
    latest.dataset_version.fingerprint === previous.dataset_version.fingerprint &&
    latest.scoring_rule_version === previous.scoring_rule_version
  );
}

/** AC-67: how a metric (`rate`) of the latest finished run changed against the previous run:
    "New case set" (`new`) without a previous run of the same dataset and scoring rule versions,
    otherwise the difference in whole points, "—" when either value is unknown. */
export function metricChange(
  latest: EvalRun,
  previous: EvalRun | null,
  rate: (metrics: EvalRunMetrics) => number | null,
): MetricChange {
  if (previous === null || !isComparable(latest, previous)) return { kind: "new" };
  const now = rate(latest.metrics);
  const before = rate(previous.metrics);
  const delta = now === null || before === null ? null : now - before;
  return { kind: "delta", text: formatPointsDelta(delta), tone: deltaTone(delta, true) };
}

/** Whether a change is an improvement: a higher rate is good, more invalid citations or cost is
    bad. A change that rounds to zero points, or an unknown one, is neutral. */
export function deltaTone(delta: number | null, higherIsBetter: boolean): DeltaTone {
  if (delta === null || toPoints(delta) === 0) return "neutral";
  return delta > 0 === higherIsBetter ? "good" : "bad";
}

export interface PromptLine {
  kind: "same" | "added" | "removed";
  text: string;
}

/** A line diff that takes longer than this is shown as a full replacement instead. */
const PROMPT_DIFF_TIMEOUT_MS = 250;

function lineKind(change: { added: boolean; removed: boolean }): PromptLine["kind"] {
  if (change.added) return "added";
  return change.removed ? "removed" : "same";
}

function linesOf(text: string): string[] {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/** AC-49: the system prompts' unchanged, removed and added lines, in order. Two very different
    long prompts fall back to every older line removed and every newer line added, so the
    comparison never blocks the page. */
export function promptDiff(older: string, newer: string): PromptLine[] {
  const changes = diffLines(older, newer, { timeout: PROMPT_DIFF_TIMEOUT_MS });
  if (!changes) {
    return [
      ...linesOf(older).map((text) => ({ kind: "removed" as const, text })),
      ...linesOf(newer).map((text) => ({ kind: "added" as const, text })),
    ];
  }
  return changes.flatMap((change) => {
    const kind = lineKind(change);
    return linesOf(change.value).map((text) => ({ kind, text }));
  });
}

type SkillChange = EvalComparison["skills_changed"][number];

type Step = { from: number; to: number };

export type SkillChangeView =
  | { kind: "added"; name: string; version: number }
  | { kind: "removed"; name: string; version: number }
  | { kind: "changed"; name: string; version: Step | null; position: Step | null };

function step(from: number, to: number): Step | null {
  return from === to ? null : { from, to };
}

/** AC-49: how a skill differs between the runs: only in the newer run, only in the older run, or
    a changed version and/or position (positions count from 1). */
export function skillChangeView(change: SkillChange): SkillChangeView {
  const { name, base_version, head_version, base_position, head_position } = change;
  if (base_version === null) return { kind: "added", name, version: head_version ?? 0 };
  if (head_version === null) return { kind: "removed", name, version: base_version };
  return {
    kind: "changed",
    name,
    version: step(base_version, head_version),
    position: step(base_position ?? 0, head_position ?? 0),
  };
}

/** AC-50: "passed trials of trials" of one run, or null when the case is not in that run. */
export function caseTallyLabel(tally: { passed: number; trials: number } | null): string | null {
  return tally === null ? null : `${tally.passed}/${tally.trials}`;
}

type CaseChange = EvalComparison["case_changes"][number];

export type CaseChangeView =
  | { kind: "both"; name: string; older: string; newer: string }
  | { kind: "only_older" | "only_newer"; name: string; tally: string };

/** AC-50: a changed case as "older → newer" passed trials, or as only in the run that has it. */
export function caseChangeView(change: CaseChange): CaseChangeView {
  const name = change.case_name;
  const older = caseTallyLabel(change.base);
  const newer = caseTallyLabel(change.head);
  if (older !== null && newer !== null) return { kind: "both", name, older, newer };
  if (older !== null) return { kind: "only_older", name, tally: older };
  return { kind: "only_newer", name, tally: newer ?? "" };
}

export type ComparisonWarning = "dataset" | "scoring_rule";

/** AC-51, AC-52: a warning for each version that differs between the compared runs. */
export function comparisonWarnings(
  comparison: Pick<EvalComparison, "same_dataset" | "same_scoring_rule">,
): ComparisonWarning[] {
  const warnings: ComparisonWarning[] = [];
  if (!comparison.same_dataset) warnings.push("dataset");
  if (!comparison.same_scoring_rule) warnings.push("scoring_rule");
  return warnings;
}

// ---- Promote (AC-53..AC-56) ----

export type PromoteState = EvalComparison["promote"]["base"];

/** AC-54: a run whose configuration is already the agent's is "Already current" and disabled.
    AC-56: a run with a missing skill stays selectable; its confirmation names the skills. */
export function promoteButton(state: PromoteState): {
  disabled: boolean;
  label: "promote" | "already_current";
} {
  const current = state === "already_current";
  return { disabled: current, label: current ? "already_current" : "promote" };
}

interface CatalogSkill {
  id: string;
  name: string;
  enabled: boolean;
  version: number;
}

export interface PromoteConfirmLists {
  versionChanged: { name: string; runVersion: number; currentVersion: number }[];
  disabled: { name: string }[];
}

/** AC-55: the run's skills, in its order, whose current version differs from the version the run
    used, and those that are disabled now, under their current names. A skill that no longer
    exists is left to the server's refusal (AC-56). */
export function promoteConfirmLists(
  runSkills: EvalRunConfig["skills"],
  catalog: readonly CatalogSkill[],
): PromoteConfirmLists {
  const current = runSkills.flatMap((used) => {
    const skill = catalog.find((item) => item.id === used.id);
    return skill ? [{ used, skill }] : [];
  });
  return {
    versionChanged: current
      .filter(({ used, skill }) => used.version !== skill.version)
      .map(({ used, skill }) => ({
        name: skill.name,
        runVersion: used.version,
        currentVersion: skill.version,
      })),
    disabled: current
      .filter(({ skill }) => !skill.enabled)
      .map(({ skill }) => ({ name: skill.name })),
  };
}

export type PromoteFailure =
  | { kind: "skill_missing"; names: string[] }
  | { kind: "message"; message: string }
  | { kind: "already_current" }
  | { kind: "rate_limited" }
  | { kind: "unknown" };

function missingSkillNames(details: unknown): string[] | null {
  if (typeof details !== "object" || details === null) return null;
  const names = (details as { missing_skills?: unknown }).missing_skills;
  const valid =
    Array.isArray(names) && names.length > 0 && names.every((n) => typeof n === "string");
  return valid ? (names as string[]) : null;
}

/** Why a Promote failed, as the confirmation shows it. AC-56: a 409 `skill_missing` names the
    missing skills from `details.missing_skills`, or shows the server's message. */
export function promoteFailure(error: unknown): PromoteFailure | null {
  if (!error) return null;
  const code = evalFailureCode(error);
  if (code === "rate_limited" || code === "already_current") return { kind: code };
  if (code !== "skill_missing" || !(error instanceof ApiError)) return { kind: "unknown" };
  const names = missingSkillNames(error.details);
  return names ? { kind: "skill_missing", names } : { kind: "message", message: error.message };
}

// ---- Run status (AC-35) ----

/** AC-35: finished case-trials out of all case-trials while the run is queued or running; null
    once it has finished. */
export function runProgress(
  run: Pick<EvalRun, "status" | "progress">,
): { done: number; total: number } | null {
  return isRunActive(run) ? { done: run.progress.done, total: run.progress.total } : null;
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

/** Why "Run evals" is blocked beyond `RunBlocker`: the agent's case list failed to load. */
export type RunAvailabilityBlocker = RunBlocker | "cases_failed";

/** Whether "Run evals" can be pressed: once the agent's case count and runs are known (`ready`),
    and why not (`blocker`, AC-28, AC-29) as soon as either one decides it. A case list that still
    loads is not "no cases"; one that failed to load (`casesFailed`) is its own blocker, so the
    button explains itself instead of staying disabled for good. */
export function runEvalAvailability(
  caseCount: number | undefined,
  runs: readonly EvalRun[] | undefined,
  casesFailed = false,
): { ready: boolean; blocker: RunAvailabilityBlocker | null } {
  const active = activeRun(runs);
  if (caseCount === undefined) {
    if (casesFailed) return { ready: false, blocker: "cases_failed" };
    return { ready: false, blocker: active ? "run_active" : null };
  }
  return { ready: runs !== undefined, blocker: runBlocker(caseCount, active) };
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

// ---- Case-trial results (AC-20, AC-21, AC-32, AC-44) ----

export type CaseOutcome = "passed" | "failed" | "errored";

/** AC-32, AC-44: an errored case-trial is errored; a scored one passed or failed. */
export function caseOutcome(result: Pick<EvalCaseResult, "status" | "pass">): CaseOutcome {
  if (result.status === "errored") return "errored";
  return result.pass ? "passed" : "failed";
}

/** "line 12" or "lines 12–14"; a missing or malformed number is "?". */
export function formatLines(start: number, end: number): string {
  const shown = (line: number) => (Number.isFinite(line) ? String(line) : "?");
  return start === end ? `line ${shown(start)}` : `lines ${shown(start)}–${shown(end)}`;
}

/** "expected N, got M": N is the number of `must_find` expectations, M the number of kept
    findings (plan A3). */
export function trialCounts(result: EvalCaseResult): { expected: number; got: number } {
  return {
    expected: result.expectations.filter((row) => row.kind === "must_find").length,
    got: result.kept_findings.length,
  };
}

export interface TrialResultView {
  outcome: CaseOutcome;
  /** "expected N, got M"; null for an errored trial, which scored nothing. */
  counts: { expected: number; got: number } | null;
  duration: string;
  cost: string;
  error: string | null;
}

/** AC-20, AC-21, AC-32: what a trial result shows in the case editor and in a case row: passed,
    failed or errored with its reason, "expected N, got M" unless it errored, the duration and the
    cost. */
export function trialResultView(result: EvalCaseResult): TrialResultView {
  const outcome = caseOutcome(result);
  return {
    outcome,
    counts: outcome === "errored" ? null : trialCounts(result),
    duration: formatDuration(result.duration_ms),
    cost: formatCost(result.cost_usd),
    error: result.error,
  };
}

/** A duration in seconds with one decimal. */
export function formatDuration(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}
