import { diffLines, touchesSpans, type CaseExpectation, type ParsedDiff } from './case-rules.js';
import { sliceFileDiff } from './diff-slice.js';
import type { ExpectationKind } from './scoring.js';

/** The finding fields a case draft reads (EP AC-2, AC-3). */
export interface DraftFinding {
  file: string;
  start_line: number;
  end_line: number;
  severity: string;
  category: string;
  title: string;
  accepted_at: Date | null;
  dismissed_at: Date | null;
}

/**
 * The expectation kind the finding's decision gives at this moment: accepted
 * gives `must_find`, dismissed gives `must_not_flag` (AC-2, AC-3), and an
 * undecided finding gives none (AC-1).
 */
export function expectationKindFor(finding: Pick<DraftFinding, 'accepted_at' | 'dismissed_at'>): ExpectationKind | null {
  const { accepted_at: accepted, dismissed_at: dismissed } = finding;
  // Accepting clears the dismissal and the other way round; if both are set, the later one counts.
  if (accepted && (!dismissed || accepted > dismissed)) return 'must_find';
  if (dismissed) return 'must_not_flag';
  return null;
}

const SEVERITIES = ['CRITICAL', 'WARNING', 'SUGGESTION'] as const;
type Severity = (typeof SEVERITIES)[number];

function isSeverity(value: string): value is Severity {
  return (SEVERITIES as readonly string[]).includes(value);
}

/**
 * One expectation at the finding's file and lines, with its severity,
 * category and title for display (AC-2). Stored finding lines have no lower
 * bound, so the range is moved into what a case accepts: start line 1 or
 * more, end line not before it.
 */
export function draftExpectation(finding: DraftFinding, kind: ExpectationKind): CaseExpectation {
  const start = Math.max(1, finding.start_line);
  return {
    kind,
    file: finding.file,
    start_line: start,
    end_line: Math.max(start, finding.end_line),
    severity: isSeverity(finding.severity) ? finding.severity : null,
    category: finding.category,
    title: finding.title,
  };
}

/** The longest case name the case contract accepts. */
export const CASE_NAME_MAX = 120;
const FALLBACK_NAME = 'Case from finding';

/** The first `length` UTF-16 units of `text`, without a lone high surrogate at the cut, end-trimmed. */
function cut(text: string, length: number): string {
  if (text.length <= length) return text;
  const head = text.slice(0, length);
  const last = head.charCodeAt(head.length - 1);
  return (last >= 0xd800 && last <= 0xdbff ? head.slice(0, -1) : head).trimEnd();
}

/**
 * A case name derived from the finding title (AC-2): one line, at most
 * `CASE_NAME_MAX` characters, and not used by another case of the agent in
 * any letter case (AC-15). A used name gets the first free number, " (2)"
 * and up, so a draft from a finding that already has a case can be saved
 * without a rename (AC-9).
 */
export function draftCaseName(title: string, taken: readonly string[]): string {
  const base = title.replace(/\s+/g, ' ').trim() || FALLBACK_NAME;
  const used = new Set(taken.map((name) => name.toLowerCase()));
  const first = cut(base, CASE_NAME_MAX);
  if (!used.has(first.toLowerCase())) return first;
  // At most `taken.length` numbers can be in use, so this ends by `taken.length + 2`.
  for (let number = 2; ; number += 1) {
    const suffix = ` (${number})`;
    const name = `${cut(base, CASE_NAME_MAX - suffix.length)}${suffix}`;
    if (!used.has(name.toLowerCase())) return name;
  }
}

/** A warning of a case draft (AC-6, AC-8). */
export type DraftWarning = 'file_not_in_diff' | 'lines_outside_hunks' | 'diff_unavailable';

/** The pull request's current diff as the draft sees it. */
export interface PullDiff {
  /** The raw unified diff, or null when none could be loaded. */
  raw: string | null;
  /** The paths in the pull request's stored file list. */
  changedFiles: readonly string[];
}

/**
 * The diff of the finding's file: its exact-path slice of the pull request
 * diff. Without a slice the draft diff is empty, with `diff_unavailable` when
 * no diff was loaded or the pull request changes the file but the diff holds
 * no patch of it (AC-8), and `file_not_in_diff` when the pull request no
 * longer changes the file (AC-6).
 */
export function draftFileDiff(
  pull: PullDiff,
  file: string,
): { diff: string; warning: 'file_not_in_diff' | 'diff_unavailable' | null } {
  const slice = pull.raw === null ? null : sliceFileDiff(pull.raw, file);
  if (slice !== null) return { diff: slice, warning: null };
  if (pull.raw === null || pull.changedFiles.includes(file)) return { diff: '', warning: 'diff_unavailable' };
  return { diff: '', warning: 'file_not_in_diff' };
}

/** AC-6: whether the expectation's file is in the draft diff and its range touches a hunk of it. */
export function lineWarnings(expectation: CaseExpectation, diff: ParsedDiff): DraftWarning[] {
  const spans = diffLines(diff).get(expectation.file);
  if (!spans) return ['file_not_in_diff'];
  return touchesSpans(spans, expectation.start_line, expectation.end_line) ? [] : ['lines_outside_hunks'];
}
