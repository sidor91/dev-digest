import type { ScoringExpectation } from './scoring.js';

/** The parts of a parsed unified diff the case rules read; `UnifiedDiff` fits it. */
export interface ParsedDiff {
  files: readonly {
    path: string;
    hunks: readonly { newStart: number; newLines: number; newLineNumbers?: readonly number[] }[];
  }[];
}

/** A case expectation; severity, category and title are for display and play no part in any rule. */
export interface CaseExpectation extends ScoringExpectation {
  severity?: 'CRITICAL' | 'WARNING' | 'SUGGESTION' | null;
  category?: string | null;
  title?: string | null;
}

export interface CaseRulesInput {
  expectations: readonly ScoringExpectation[];
  expect_no_findings: boolean;
}

export type CaseIssueCode =
  | 'diff_unparseable'
  | 'no_expectations'
  | 'expectations_with_no_findings'
  | 'start_line_below_1'
  | 'end_before_start'
  | 'file_not_in_diff'
  | 'lines_outside_hunks'
  | 'conflicting_expectations';

export interface CaseIssue {
  code: CaseIssueCode;
  /** The field of `EvalCaseInput` the issue is about, e.g. `['expectations', 2, 'file']`. */
  path: (string | number)[];
  message: string;
  /** For `conflicting_expectations`: the 0-based row this row overlaps (AC-14 names both rows). */
  conflicts_with?: number;
}

/** An inclusive range of new-side lines. */
type Span = readonly [first: number, last: number];

/**
 * New-side lines that hunks cover, per file path, as sorted disjoint spans.
 *
 * It is the coverage `buildLineIndex` in `@devdigest/reviewer-core/grounding.js`
 * computes, so an expectation touches a hunk exactly when the engine would keep
 * a finding on the same lines: a hunk's new-side line numbers, or its declared
 * new range when it has none, and the last entry of a path repeated in the
 * diff wins. Spans instead of a set of lines keep a pasted hunk header that
 * declares billions of lines from costing time or memory.
 */
export type DiffLines = ReadonlyMap<string, readonly Span[]>;

export function diffLines(diff: ParsedDiff): DiffLines {
  const index = new Map<string, readonly Span[]>();
  for (const file of diff.files) {
    const spans: Span[] = [];
    for (const hunk of file.hunks) {
      if (hunk.newLineNumbers && hunk.newLineNumbers.length > 0) {
        for (const line of hunk.newLineNumbers) spans.push([line, line]);
      } else {
        spans.push([hunk.newStart, hunk.newStart + Math.max(hunk.newLines, 1) - 1]);
      }
    }
    index.set(file.path, mergeSpans(spans));
  }
  return index;
}

function mergeSpans(spans: Span[]): Span[] {
  const sorted = [...spans].sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const [first, last] of sorted) {
    const previous = merged[merged.length - 1];
    if (previous && first <= previous[1] + 1) previous[1] = Math.max(previous[1], last);
    else merged.push([first, last]);
  }
  return merged;
}

/** The number of leading items of `items` that satisfy `before`, which must hold for a prefix only. */
function prefixLength<T>(items: readonly T[], before: (item: T) => boolean): number {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (before(items[middle]!)) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** True when `[start, end]` shares a line with a span; a binary search, so the range length does not matter. */
export function touchesSpans(spans: readonly Span[], start: number, end: number): boolean {
  // The first span that does not end before `start`.
  const span = spans[prefixLength(spans, ([, last]) => last < start)];
  return span !== undefined && span[0] <= end;
}

/** AC-11: a case diff needs at least one file with at least one hunk. */
export function hasHunk(diff: ParsedDiff): boolean {
  return diff.files.some((file) => file.hunks.length > 0);
}

/** The case checks of AC-11 to AC-14, case-level issues first, then rows in order. */
export function checkCase(input: CaseRulesInput, diff: ParsedDiff): CaseIssue[] {
  const issues: CaseIssue[] = [];
  if (!hasHunk(diff)) {
    issues.push({ code: 'diff_unparseable', path: ['input_diff'], message: 'The diff has no file with a hunk.' });
  }
  issues.push(...expectationCountIssues(input));
  const lines = diffLines(diff);
  const conflicts = conflictingRows(input.expectations);
  input.expectations.forEach((expectation, row) => {
    issues.push(...rowIssues(expectation, row, lines));
    const other = conflicts.get(row);
    if (other !== undefined) {
      issues.push({
        code: 'conflicting_expectations',
        path: ['expectations', row],
        conflicts_with: other,
        message: `This ${expectation.kind} expectation overlaps the ${input.expectations[other]!.kind} expectation in row ${other + 1}.`,
      });
    }
  });
  return issues;
}

interface Row {
  row: number;
  start: number;
  end: number;
}

/**
 * AC-14: for each row, one `must_find` or `must_not_flag` row of the other kind
 * whose range overlaps it in the same file (the `rangesMatch` rule of
 * ADR-0001). Rows with malformed lines take no part. Sorting keeps this
 * O(n log n), so a body with many rows cannot make it compare every pair.
 */
function conflictingRows(expectations: readonly ScoringExpectation[]): Map<number, number> {
  const byFile = new Map<string, { must_find: Row[]; must_not_flag: Row[] }>();
  expectations.forEach(({ kind, file, start_line: start, end_line: end }, row) => {
    if (start < 1 || end < start) return;
    let group = byFile.get(file);
    if (!group) {
      group = { must_find: [], must_not_flag: [] };
      byFile.set(file, group);
    }
    group[kind].push({ row, start, end });
  });
  const partners = new Map<number, number>();
  for (const { must_find: found, must_not_flag: flagged } of byFile.values()) {
    if (found.length === 0 || flagged.length === 0) continue;
    findPartners(found, flagged, partners);
    findPartners(flagged, found, partners);
  }
  return partners;
}

/** For each row of `rows`, records one row of `others` that overlaps it. */
function findPartners(rows: readonly Row[], others: readonly Row[], partners: Map<number, number>): void {
  const sorted = [...others].sort((a, b) => a.start - b.start);
  // reach[i]: the row with the largest end among sorted[0..i].
  const reach: Row[] = [];
  for (const other of sorted) {
    const previous = reach[reach.length - 1];
    reach.push(previous && previous.end >= other.end ? previous : other);
  }
  for (const row of rows) {
    // Of the rows that start no later than `row` ends, the one that ends last overlaps it if any does.
    const starting = prefixLength(sorted, (other) => other.start <= row.end);
    const widest = starting > 0 ? reach[starting - 1] : undefined;
    if (widest && widest.end >= row.start) partners.set(row.row, widest.row);
  }
}

/** AC-13, per row: the line range is well formed, its file is in the diff, and it touches a hunk. */
function rowIssues(expectation: ScoringExpectation, row: number, lines: DiffLines): CaseIssue[] {
  if (expectation.start_line < 1) {
    return [
      {
        code: 'start_line_below_1',
        path: ['expectations', row, 'start_line'],
        message: 'The start line must be 1 or more.',
      },
    ];
  }
  if (expectation.end_line < expectation.start_line) {
    return [
      {
        code: 'end_before_start',
        path: ['expectations', row, 'end_line'],
        message: 'The end line must not be before the start line.',
      },
    ];
  }
  const { file, start_line: start, end_line: end } = expectation;
  const spans = lines.get(file);
  if (!spans) {
    return [
      {
        code: 'file_not_in_diff',
        path: ['expectations', row, 'file'],
        message: `The file ${file} is not in the case diff.`,
      },
    ];
  }
  if (!touchesSpans(spans, start, end)) {
    return [
      {
        code: 'lines_outside_hunks',
        path: ['expectations', row],
        message: `Lines ${start}-${end} of ${file} touch no hunk of the case diff.`,
      },
    ];
  }
  return [];
}

/** AC-12: a case expects either findings at given places or no findings at all. */
function expectationCountIssues(input: CaseRulesInput): CaseIssue[] {
  const count = input.expectations.length;
  if (count === 0 && !input.expect_no_findings) {
    return [
      {
        code: 'no_expectations',
        path: ['expectations'],
        message: 'Add an expectation or turn on "Expect no findings".',
      },
    ];
  }
  if (count > 0 && input.expect_no_findings) {
    return [
      {
        code: 'expectations_with_no_findings',
        path: ['expect_no_findings'],
        message: 'A case that expects no findings cannot have expectations.',
      },
    ];
  }
  return [];
}
