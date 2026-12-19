/** Stored with every run; a changed rule needs a new ADR and a new version. */
export const SCORING_RULE_VERSION = 'file-line-overlap/1';

/** A file path with an inclusive line range on the new side of a diff. */
export interface LineRange {
  file: string;
  start_line: number;
  end_line: number;
}

/**
 * The ADR-0001 match rule: the same file path and at least one shared line,
 * both ends inclusive. Title, severity, category and kind play no part.
 */
export function rangesMatch(a: LineRange, b: LineRange): boolean {
  return a.file === b.file && a.start_line <= b.end_line && b.start_line <= a.end_line;
}

export type ExpectationKind = 'must_find' | 'must_not_flag';

/** An expectation of a case: a place where a finding must or must not appear. */
export interface ScoringExpectation extends LineRange {
  kind: ExpectationKind;
}

/** `found`/`missed` for `must_find`; `hit`/`not_hit` for `must_not_flag`. */
export type ExpectationOutcome = 'found' | 'missed' | 'hit' | 'not_hit';

export type FindingClass = 'true_positive' | 'false_positive' | 'neither';

/** One case-trial as the engine left it: the case's rules and its kept and dropped findings. */
export interface CaseTrialInput {
  expectations: readonly ScoringExpectation[];
  expect_no_findings: boolean;
  kept: readonly LineRange[];
  dropped: readonly LineRange[];
}

export interface ScoredCaseTrial {
  /** One outcome per expectation, in the input order. */
  outcomes: ExpectationOutcome[];
  /** One class per kept finding, in the input order. */
  kept_classes: FindingClass[];
  kept_count: number;
  dropped_count: number;
  pass: boolean;
}

function outcomeOf(expectation: ScoringExpectation, kept: readonly LineRange[]): ExpectationOutcome {
  const matched = kept.some((finding) => rangesMatch(finding, expectation));
  if (expectation.kind === 'must_find') return matched ? 'found' : 'missed';
  return matched ? 'hit' : 'not_hit';
}

/**
 * AC-38, rules in the spec's order: a match with any `must_find` is a true
 * positive; otherwise a match with a `must_not_flag`, or any finding of an
 * "Expect no findings" case, is a false positive; anything else is neither.
 */
function classOf(finding: LineRange, input: CaseTrialInput): FindingClass {
  const matches = (kind: ExpectationKind) =>
    input.expectations.some((expectation) => expectation.kind === kind && rangesMatch(finding, expectation));
  if (matches('must_find')) return 'true_positive';
  if (input.expect_no_findings || matches('must_not_flag')) return 'false_positive';
  return 'neither';
}

export function scoreCaseTrial(input: CaseTrialInput): ScoredCaseTrial {
  const outcomes = input.expectations.map((expectation) => outcomeOf(expectation, input.kept));
  const kept_classes = input.kept.map((finding) => classOf(finding, input));
  // AC-41. Dropped findings play no part here (AC-40).
  const pass =
    !outcomes.includes('missed') &&
    !outcomes.includes('hit') &&
    !(input.expect_no_findings && input.kept.length > 0);
  return {
    outcomes,
    kept_classes,
    kept_count: input.kept.length,
    dropped_count: input.dropped.length,
    pass,
  };
}

/** A case-trial of a run: scored, or errored (failed or timed out, AC-32). */
export type CaseTrialRecord = { status: 'scored'; score: ScoredCaseTrial } | { status: 'errored' };

/** The metrics of a run; shapes match `EvalRunMetrics` in the spec's Contracts. */
export interface RunMetrics {
  recall: number | null;
  precision: number | null;
  grounding_pass_rate: number | null;
  invalid_citations: number;
  case_trials_passed: number;
  case_trials_scored: number;
  case_trials_errored: number;
}

/** A ratio that is null when there is nothing to divide by (AC-37, AC-39, AC-40). */
function ratio(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : numerator / denominator;
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

function count<T>(items: readonly T[], predicate: (item: T) => boolean): number {
  return items.filter(predicate).length;
}

/**
 * Run metrics over scored case-trials only; errored case-trials enter no
 * metric and are only counted (AC-32).
 */
export function runMetrics(trials: readonly CaseTrialRecord[]): RunMetrics {
  const scores = trials.flatMap((trial) => (trial.status === 'scored' ? [trial.score] : []));
  const outcomes = scores.flatMap((score) => score.outcomes);
  const found = count(outcomes, (outcome) => outcome === 'found');
  const mustFind = found + count(outcomes, (outcome) => outcome === 'missed');
  const classes = scores.flatMap((score) => score.kept_classes);
  const truePositives = count(classes, (cls) => cls === 'true_positive');
  const falsePositives = count(classes, (cls) => cls === 'false_positive');
  const kept = sum(scores.map((score) => score.kept_count));
  const dropped = sum(scores.map((score) => score.dropped_count));
  return {
    recall: ratio(found, mustFind),
    precision: ratio(truePositives, truePositives + falsePositives),
    grounding_pass_rate: ratio(kept, kept + dropped),
    invalid_citations: dropped,
    case_trials_passed: count(scores, (score) => score.pass),
    case_trials_scored: scores.length,
    case_trials_errored: trials.length - scores.length,
  };
}
