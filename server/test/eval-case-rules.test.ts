import { describe, it, expect } from 'vitest';
import { buildLineIndex } from '@devdigest/reviewer-core/grounding.js';
import { parseUnifiedDiff } from '../src/adapters/git/diff-parser.js';
import { checkCase, type CaseRulesInput } from '../src/modules/eval/domain/case-rules.js';
import type { ScoringExpectation } from '../src/modules/eval/domain/scoring.js';

/**
 * One file, `src/a.ts`, whose hunk covers new-side lines 10 to 12. It has no
 * trailing newline: `parseUnifiedDiff` reads the empty last line of a diff
 * that ends with one as a context line, which would cover line 13 as well.
 */
const DIFF = [
  'diff --git a/src/a.ts b/src/a.ts',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -10,2 +10,3 @@',
  ' const a = 1;',
  '+const token = "fake";',
  ' const b = 2;',
].join('\n');

function mustFind(file: string, start_line: number, end_line: number): ScoringExpectation {
  return { kind: 'must_find', file, start_line, end_line };
}

function mustNotFlag(file: string, start_line: number, end_line: number): ScoringExpectation {
  return { kind: 'must_not_flag', file, start_line, end_line };
}

function input(overrides: Partial<CaseRulesInput> = {}): CaseRulesInput {
  return { expectations: [mustFind('src/a.ts', 11, 11)], expect_no_findings: false, ...overrides };
}

const codes = (rawDiff: string, rules: CaseRulesInput) =>
  checkCase(rules, parseUnifiedDiff(rawDiff)).map((issue) => issue.code);

describe('checkCase: the case diff (AC-11)', () => {
  it.each([
    ['empty text', ''],
    ['text that is not a diff', 'just some notes\nno hunks here'],
    ['a file header without a hunk', 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n'],
  ])('rejects %s, which has no file with a hunk', (_label, rawDiff) => {
    const issues = checkCase(input({ expectations: [] , expect_no_findings: true }), parseUnifiedDiff(rawDiff));
    // A diff with no file that has at least one hunk is reported on the diff field.
    expect(issues).toEqual([
      { code: 'diff_unparseable', path: ['input_diff'], message: expect.any(String) },
    ]);
  });

  it('accepts a diff with one file and one hunk', () => {
    // A parsable diff with a valid expectation gives no issue.
    expect(codes(DIFF, input())).toEqual([]);
  });
});

describe('checkCase: expectations and "Expect no findings" (AC-12)', () => {
  it('rejects a case with no expectation while "Expect no findings" is off', () => {
    const issues = checkCase(input({ expectations: [], expect_no_findings: false }), parseUnifiedDiff(DIFF));
    // A case must expect something: an expectation or no findings at all.
    expect(issues).toEqual([{ code: 'no_expectations', path: ['expectations'], message: expect.any(String) }]);
  });

  it('rejects a case with "Expect no findings" on together with an expectation', () => {
    const issues = checkCase(input({ expect_no_findings: true }), parseUnifiedDiff(DIFF));
    // "Expect no findings" excludes every expectation.
    expect(issues).toEqual([
      { code: 'expectations_with_no_findings', path: ['expect_no_findings'], message: expect.any(String) },
    ]);
  });

  it('accepts "Expect no findings" with no expectation', () => {
    // A case that expects no findings and lists no expectation is valid.
    expect(codes(DIFF, input({ expectations: [], expect_no_findings: true }))).toEqual([]);
  });
});

describe('checkCase: expectation lines (AC-13)', () => {
  it.each([
    ['0', 0],
    ['-1', -1],
  ])('rejects a start line of %s, below 1, on that row', (_label, start) => {
    const rules = input({ expectations: [mustFind('src/a.ts', 11, 11), mustFind('src/a.ts', start, 11)] });
    const issues = checkCase(rules, parseUnifiedDiff(DIFF));
    // The row whose start line is below 1 is marked on its start line.
    expect(issues).toEqual([
      { code: 'start_line_below_1', path: ['expectations', 1, 'start_line'], message: expect.any(String) },
    ]);
  });

  it('rejects an end line one below its start line, on that row', () => {
    const rules = input({ expectations: [mustFind('src/a.ts', 12, 11)] });
    const issues = checkCase(rules, parseUnifiedDiff(DIFF));
    // The row whose end line is before its start line is marked on its end line.
    expect(issues).toEqual([
      { code: 'end_before_start', path: ['expectations', 0, 'end_line'], message: expect.any(String) },
    ]);
  });

  it('accepts a one-line range whose end line equals its start line', () => {
    // An end line equal to the start line is a valid one-line range.
    expect(codes(DIFF, input({ expectations: [mustFind('src/a.ts', 10, 10)] }))).toEqual([]);
  });
});

/** Two files: `src/a.ts` covers lines 10 to 12; `src/b.ts` has a deletion-only hunk declared at line 4; `src/gone.ts` is deleted. */
const MULTI_DIFF = [
  DIFF,
  'diff --git a/src/b.ts b/src/b.ts',
  '--- a/src/b.ts',
  '+++ b/src/b.ts',
  '@@ -4,1 +4,0 @@',
  '-const old = 1;',
  'diff --git a/src/gone.ts b/src/gone.ts',
  'deleted file mode 100644',
  '--- a/src/gone.ts',
  '+++ /dev/null',
  '@@ -1,2 +0,0 @@',
  '-a',
  '-b',
  '',
].join('\n');

describe('checkCase: expectation file and hunks (AC-13)', () => {
  it.each([
    ['a file that is not in the diff', 'src/other.ts'],
    ['a path that only ends like a diff file', 'a.ts'],
    ['a path that differs in letter case', 'SRC/a.ts'],
    ['a deleted file, which has no new-side lines', 'src/gone.ts'],
  ])('rejects %s on its file field', (_label, file) => {
    const issues = checkCase(input({ expectations: [mustFind(file, 1, 1)] }), parseUnifiedDiff(MULTI_DIFF));
    // An expectation must name a file of the case diff, by its exact path.
    expect(issues).toEqual([
      { code: 'file_not_in_diff', path: ['expectations', 0, 'file'], message: expect.stringContaining(file) },
    ]);
  });

  it.each([
    ['ends one line before the hunk', 9, 9],
    ['starts one line after the hunk', 13, 20],
  ])('rejects a range that %s', (_label, start, end) => {
    const issues = checkCase(input({ expectations: [mustNotFlag('src/a.ts', start, end)] }), parseUnifiedDiff(DIFF));
    // A range that touches no hunk of its file is marked on its row, naming the file and lines.
    expect(issues).toEqual([
      {
        code: 'lines_outside_hunks',
        path: ['expectations', 0],
        message: expect.stringContaining(`${start}-${end} of src/a.ts`),
      },
    ]);
  });

  it.each([
    ['ends on the first hunk line', 1, 10],
    ['starts on the last hunk line', 12, 40],
    ['covers the whole hunk and more', 1, 100],
  ])('accepts a range that %s', (_label, start, end) => {
    // A range that shares at least one line with a hunk touches it.
    expect(codes(DIFF, input({ expectations: [mustFind('src/a.ts', start, end)] }))).toEqual([]);
  });

  it('decides hunk touches line by line the way the engine grounds findings', () => {
    const diff = parseUnifiedDiff(MULTI_DIFF);
    const engineLines = buildLineIndex(diff as Parameters<typeof buildLineIndex>[0]);
    const lines = Array.from({ length: 20 }, (_, index) => index + 1);
    const ours = (file: string) =>
      lines.filter((line) => checkCase(input({ expectations: [mustFind(file, line, line)] }), diff).length === 0);
    const engine = (file: string) => lines.filter((line) => engineLines.get(file)?.has(line) ?? false);
    // A one-line expectation touches a hunk exactly when the engine would keep a finding on that line.
    expect({ a: ours('src/a.ts'), b: ours('src/b.ts') }).toEqual({ a: engine('src/a.ts'), b: engine('src/b.ts') });
  });

  it('checks a hunk that declares two billion lines and a range up to the largest safe line within 1 s', () => {
    const huge = 'diff --git a/big.ts b/big.ts\n--- a/big.ts\n+++ b/big.ts\n@@ -1 +1,2000000000 @@\n';
    const rules = input({
      expectations: [
        mustFind('big.ts', 1_999_999_999, 1_999_999_999),
        mustFind('big.ts', 2_000_000_001, Number.MAX_SAFE_INTEGER),
        mustFind('src/a.ts', 1, Number.MAX_SAFE_INTEGER),
      ],
    });
    const started = performance.now();
    const issues = checkCase(rules, parseUnifiedDiff(`${huge}${DIFF}`));
    const elapsed = performance.now() - started;
    // Only the range past the declared hunk touches no hunk.
    expect(issues.map((issue) => [issue.code, issue.path])).toEqual([['lines_outside_hunks', ['expectations', 1]]]);
    // The check does not walk the declared lines or the range one by one.
    expect(elapsed).toBeLessThan(1000);
  });
});

describe('checkCase: overlapping must_find and must_not_flag rows (AC-14)', () => {
  it('names both rows when they share one line of the same file', () => {
    const rules = input({ expectations: [mustFind('src/a.ts', 10, 11), mustNotFlag('src/a.ts', 11, 12)] });
    const issues = checkCase(rules, parseUnifiedDiff(DIFF));
    // Each of the two rows is marked and points at the other one.
    expect(issues).toEqual([
      { code: 'conflicting_expectations', path: ['expectations', 0], conflicts_with: 1, message: expect.stringContaining('row 2') },
      { code: 'conflicting_expectations', path: ['expectations', 1], conflicts_with: 0, message: expect.stringContaining('row 1') },
    ]);
  });

  it.each([
    ['adjacent ranges of one file', [mustFind('src/a.ts', 10, 11), mustNotFlag('src/a.ts', 12, 12)]],
    ['the same lines of two files', [mustFind('src/a.ts', 10, 12), mustNotFlag('src/b.ts', 4, 4)]],
    ['two must_find rows on the same lines', [mustFind('src/a.ts', 10, 12), mustFind('src/a.ts', 10, 12)]],
    ['two must_not_flag rows on the same lines', [mustNotFlag('src/a.ts', 10, 12), mustNotFlag('src/a.ts', 10, 12)]],
  ])('accepts %s', (_label, expectations) => {
    // Only a must_find and a must_not_flag row that overlap in one file conflict.
    expect(codes(MULTI_DIFF, input({ expectations }))).toEqual([]);
  });

  it('checks 60,000 rows that all overlap within 1 s, marking each row once', () => {
    const expectations = Array.from({ length: 60_000 }, (_, row) =>
      row % 2 === 0 ? mustFind('src/a.ts', 10, 12) : mustNotFlag('src/a.ts', 11, 11),
    );
    const started = performance.now();
    const issues = checkCase(input({ expectations }), parseUnifiedDiff(DIFF));
    const elapsed = performance.now() - started;
    // Every row gets exactly one conflict issue.
    expect(issues.filter((issue) => issue.code === 'conflicting_expectations')).toHaveLength(60_000);
    // The check does not compare every pair of rows.
    expect(elapsed).toBeLessThan(1000);
  });
});
