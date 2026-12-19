/** A skill as a run copied it: what the asterisk of AC-47 compares. */
export interface SkillKey {
  id: string;
  version: number;
}

export type HistoryStatus = 'queued' | 'running' | 'succeeded' | 'failed';

/** The three rates a dashboard tracks and an alert names (AC-62, AC-64), in display order. */
export const TRACKED_METRICS = ['recall', 'precision', 'grounding_pass_rate'] as const;
export type TrackedMetric = (typeof TRACKED_METRICS)[number];

/** The facts of a run the history rules read; a stored run has these and more. */
export interface HistoryRun {
  id: string;
  agent_id: string;
  status: HistoryStatus;
  failure_reason: string | null;
  started_at: Date;
  dataset: { fingerprint: string };
  scoring_rule_version: string;
  config: { agent_version: number; skills: readonly SkillKey[] };
  metrics: Record<TrackedMetric, number | null>;
}

export interface MetricDrop {
  metric: TrackedMetric;
  /** The drop in whole percentage points, at least 1. */
  points: number;
}

export type DashboardAlert =
  | { kind: 'drop'; drops: MetricDrop[]; agent_version: number }
  | { kind: 'failed'; reason: string };

/** Shown when a failed run has no stored reason; the run executor always stores one. */
const UNKNOWN_FAILURE = 'The run failed';
const DAY_MS = 86_400_000;

/** Start order: start time, then id, so runs started in the same millisecond keep one order. */
function byStart(a: HistoryRun, b: HistoryRun): number {
  const diff = a.started_at.getTime() - b.started_at.getTime();
  if (diff !== 0) return diff;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function oldestFirst<T extends HistoryRun>(runs: readonly T[]): T[] {
  return [...runs].sort(byStart);
}

/** The runs, newest first. */
export function newestFirst<T extends HistoryRun>(runs: readonly T[]): T[] {
  return [...runs].sort((a, b) => byStart(b, a));
}

/**
 * A finished run is a succeeded one: a failed run measured nothing (an
 * interrupted run stopped early, and "No case could be scored" scored no
 * case), so its metrics are not a result to show, compare or plot.
 */
function isFinished(run: HistoryRun): boolean {
  return run.status === 'succeeded';
}

function hasEnded(run: HistoryRun): boolean {
  return run.status === 'succeeded' || run.status === 'failed';
}

/** The skills as a set of `id@version`; order is not part of AC-47's "ids or versions". */
function skillSet(skills: readonly SkillKey[]): string {
  return skills
    .map((skill) => `${skill.id}@${skill.version}`)
    .sort()
    .join('\n');
}

/**
 * AC-47: the runs whose skills (ids or versions) differ from those of the
 * previous run of the same agent with the same agent version. The previous
 * run is the one started just before, whatever its status, since its
 * configuration copy is what was run. Pass every run of the agents, not only
 * those of a period: the previous run may be older than the period.
 */
export function skillsChangedRuns(runs: readonly HistoryRun[]): Set<string> {
  const changed = new Set<string>();
  const lastSkills = new Map<string, string>();
  for (const run of oldestFirst(runs)) {
    const key = `${run.agent_id}\n${run.config.agent_version}`;
    const skills = skillSet(run.config.skills);
    const previous = lastSkills.get(key);
    if (previous !== undefined && previous !== skills) changed.add(run.id);
    lastSkills.set(key, skills);
  }
  return changed;
}

/** The newest finished run (AC-57, AC-62); undefined without one. */
export function latestFinished<T extends HistoryRun>(runs: readonly T[]): T | undefined {
  return newestFirst(runs).find(isFinished);
}

/**
 * AC-62, AC-67: the newest finished run started before `latest` with the same
 * dataset version and scoring rule version; undefined when there is none, so
 * a metric card shows "New case set".
 */
export function previousComparable<T extends HistoryRun>(runs: readonly T[], latest: HistoryRun): T | undefined {
  return newestFirst(runs).find(
    (run) =>
      isFinished(run) &&
      byStart(run, latest) < 0 &&
      run.dataset.fingerprint === latest.dataset.fingerprint &&
      run.scoring_rule_version === latest.scoring_rule_version,
  );
}

/** Absorbs floating-point error in a drop: 0.3 - 0.29 is 0.00999…, not 0.01. */
const POINT_EPSILON = 1e-9;

/**
 * AC-62: each tracked metric that is lower in `latest` than in `previous`,
 * with the drop in whole percentage points (plan A4). A metric that is null on
 * either side cannot be compared. A drop under one point is not named (user
 * decision, review round 1 R-S5), so 0.8 to 0.794 is no drop and 0.8 to 0.79
 * is 1 point.
 */
export function metricDrops(latest: HistoryRun, previous: HistoryRun): MetricDrop[] {
  return TRACKED_METRICS.flatMap((metric) => {
    const now = latest.metrics[metric];
    const before = previous.metrics[metric];
    if (now === null || before === null) return [];
    const exact = (before - now) * 100;
    return exact >= 1 - POINT_EPSILON ? [{ metric, points: Math.round(exact) }] : [];
  });
}

/**
 * The agent dashboard banner. AC-63: when the newest ended run failed, its
 * failure reason. Otherwise AC-62: the metrics of the latest finished run that
 * dropped against the previous comparable run, with its agent version. Null
 * when neither applies. A queued or running run has not ended and is skipped.
 */
export function dashboardAlert(runs: readonly HistoryRun[]): DashboardAlert | null {
  const newestEnded = newestFirst(runs).find(hasEnded);
  if (!newestEnded) return null;
  if (newestEnded.status === 'failed') return { kind: 'failed', reason: newestEnded.failure_reason ?? UNKNOWN_FAILURE };
  const previous = previousComparable(runs, newestEnded);
  if (!previous) return null;
  const drops = metricDrops(newestEnded, previous);
  return drops.length > 0 ? { kind: 'drop', drops, agent_version: newestEnded.config.agent_version } : null;
}

/** The start of a period of `days` days that ends now. */
export function periodStart(now: Date, days: number): Date {
  return new Date(now.getTime() - days * DAY_MS);
}

/** AC-46: the runs started in the period, of any status, newest first. */
export function runsInPeriod<T extends HistoryRun>(runs: readonly T[], since: Date): T[] {
  return newestFirst(runs).filter((run) => run.started_at.getTime() >= since.getTime());
}

/** AC-64: the finished runs started in the period, in start order. */
export function trendRuns<T extends HistoryRun>(runs: readonly T[], since: Date): T[] {
  return oldestFirst(runs).filter((run) => isFinished(run) && run.started_at.getTime() >= since.getTime());
}

/** A case's result in a run, as the Evals tab lists it (AC-57). */
export type CaseRunResult = 'passed' | 'failed' | 'errored' | 'not_run';

/** One stored case-trial of a run. */
export interface CaseTrialOutcome {
  case_id: string;
  status: 'scored' | 'errored';
  pass: boolean | null;
}

/**
 * AC-57: a case's result in a run. A scored trial that failed makes it
 * failed; otherwise an errored trial makes it errored, since the case was not
 * shown to pass every trial; all trials passed make it passed. A case with no
 * trial in the run is not run.
 */
export function caseRunResult(trials: readonly CaseTrialOutcome[], caseId: string): CaseRunResult {
  const own = trials.filter((trial) => trial.case_id === caseId);
  if (own.length === 0) return 'not_run';
  if (own.some((trial) => trial.status === 'scored' && trial.pass === false)) return 'failed';
  if (own.some((trial) => trial.status === 'errored')) return 'errored';
  return 'passed';
}
