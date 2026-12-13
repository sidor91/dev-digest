import { describe, it, expect } from 'vitest';
import { parseUnifiedDiff } from '../src/adapters/git/diff-parser.js';
import {
  draftCaseName,
  draftExpectation,
  draftFileDiff,
  expectationKindFor,
  lineWarnings,
  type DraftFinding,
} from '../src/modules/eval/domain/case-draft.js';

/**
 * The pure parts of a case draft from a finding (SPEC-2026-12-13-eval-pipeline,
 * AC-2, AC-3, AC-6, AC-8, AC-9 and the "accepted then dismissed" edge case).
 */

const EARLIER = new Date('2026-12-01T10:00:00Z');
const LATER = new Date('2026-12-02T10:00:00Z');

function finding(overrides: Partial<DraftFinding> = {}): DraftFinding {
  return {
    file: 'src/a.ts',
    start_line: 11,
    end_line: 12,
    severity: 'CRITICAL',
    category: 'security',
    title: 'Hard-coded token',
    accepted_at: null,
    dismissed_at: null,
    ...overrides,
  };
}

describe('expectationKindFor: the decision at this moment', () => {
  it.each([
    ['an accepted finding', { accepted_at: EARLIER, dismissed_at: null }, 'must_find'],
    ['a dismissed finding', { accepted_at: null, dismissed_at: EARLIER }, 'must_not_flag'],
    ['an undecided finding', { accepted_at: null, dismissed_at: null }, null],
    ['a finding dismissed after it was accepted', { accepted_at: EARLIER, dismissed_at: LATER }, 'must_not_flag'],
    ['a finding accepted after it was dismissed', { accepted_at: LATER, dismissed_at: EARLIER }, 'must_find'],
  ] as const)('gives %s the expectation kind of its decision', (_label, decision, kind) => {
    // Accepted gives must_find, dismissed gives must_not_flag, undecided gives none; the later decision wins.
    expect(expectationKindFor(decision)).toBe(kind);
  });
});

describe('draftExpectation: one expectation at the finding', () => {
  it('copies the finding\'s file, lines, severity, category and title', () => {
    // The expectation names the finding's place and display fields, with the kind of its decision.
    expect(draftExpectation(finding(), 'must_find')).toEqual({
      kind: 'must_find',
      file: 'src/a.ts',
      start_line: 11,
      end_line: 12,
      severity: 'CRITICAL',
      category: 'security',
      title: 'Hard-coded token',
    });
  });

  it('leaves out a severity the eval contract does not know', () => {
    // A stored severity outside CRITICAL, WARNING and SUGGESTION is not copied.
    expect(draftExpectation(finding({ severity: 'BLOCKER' }), 'must_not_flag').severity).toBeNull();
  });

  it.each([
    ['a start line of 0', { start_line: 0, end_line: 0 }, { start_line: 1, end_line: 1 }],
    ['a negative start line', { start_line: -3, end_line: 4 }, { start_line: 1, end_line: 4 }],
    ['an end line before the start line', { start_line: 7, end_line: 5 }, { start_line: 7, end_line: 7 }],
    ['the lowest valid range', { start_line: 1, end_line: 1 }, { start_line: 1, end_line: 1 }],
  ])('turns %s into a range the case contract accepts', (_label, lines, expected) => {
    // The start line is at least 1 and the end line is not before it.
    expect(draftExpectation(finding(lines), 'must_find')).toMatchObject(expected);
  });
});

describe('draftCaseName: a name derived from the finding title', () => {
  it('uses the finding title', () => {
    // With no case of that name, the name is the title.
    expect(draftCaseName('Hard-coded token', [])).toBe('Hard-coded token');
  });

  it('joins the lines and spaces of a title into single spaces', () => {
    // A name is one line: runs of whitespace become one space, and the ends are trimmed.
    expect(draftCaseName('  Token in\n  config\tfile ', [])).toBe('Token in config file');
  });

  it.each([
    ['an empty title', ''],
    ['a blank title', ' \n\t '],
  ])('names a case from %s "Case from finding"', (_label, title) => {
    // A case name needs at least one character, so a title without text gives a fixed name.
    expect(draftCaseName(title, [])).toBe('Case from finding');
  });

  it.each([
    ['120 characters', 120, 120],
    ['121 characters', 121, 120],
    ['500 characters', 500, 120],
  ])('keeps a name from a title of %s within 120 characters', (_label, length, expected) => {
    // A case name has at most 120 characters, the longest the case contract accepts.
    expect(draftCaseName('x'.repeat(length), [])).toBe('x'.repeat(expected));
  });

  it('adds " (2)" when the agent has a case of that name in another letter case', () => {
    // Names are unique per agent without letter case, so a draft from a used finding can still be saved (AC-9).
    expect(draftCaseName('Hard-coded token', ['HARD-CODED TOKEN'])).toBe('Hard-coded token (2)');
  });

  it('counts up to the first number not in use', () => {
    // Each taken numbered name moves the draft to the next number.
    expect(draftCaseName('Token', ['Token', 'token (2)', 'Token (3)', 'Other'])).toBe('Token (4)');
  });

  it('shortens a long title so the number still fits within 120 characters', () => {
    const title = 'y'.repeat(120);
    // The title is cut so that the title and its number are 120 characters together.
    expect(draftCaseName(title, [title])).toBe(`${'y'.repeat(116)} (2)`);
  });
});

/** `src/a.ts`, whose hunk covers new-side lines 10 to 12. */
const A = ['diff --git a/src/a.ts b/src/a.ts', '--- a/src/a.ts', '+++ b/src/a.ts', '@@ -10,2 +10,3 @@', ' a', '+b', ' c'].join('\n');
/** `src/a.tsx`, a path that starts with the path of `A`. */
const A_TSX = ['diff --git a/src/a.tsx b/src/a.tsx', '--- a/src/a.tsx', '+++ b/src/a.tsx', '@@ -1,1 +1,1 @@', '-x', '+y'].join('\n');
const RAW = [A_TSX, A].join('\n');

describe('draftFileDiff: the diff of the finding\'s file at the current revision', () => {
  it('takes only the finding\'s file from the pull request diff', () => {
    // The draft diff is the exact-path slice of the finding's file, with no warning.
    expect(draftFileDiff({ raw: RAW, changedFiles: ['src/a.ts', 'src/a.tsx'] }, 'src/a.ts')).toEqual({ diff: A, warning: null });
  });

  it('gives an empty diff and diff_unavailable when no diff could be loaded (AC-8)', () => {
    // Without a loaded diff, the editor opens empty and asks for a pasted diff.
    expect(draftFileDiff({ raw: null, changedFiles: ['src/a.ts'] }, 'src/a.ts')).toEqual({ diff: '', warning: 'diff_unavailable' });
  });

  it.each([
    ['a diff without the file', RAW.replace(A, '').trim()],
    ['an empty diff', ''],
  ])('gives an empty diff and diff_unavailable when the file is changed but %s holds no patch of it (AC-8)', (_label, raw) => {
    // A file of the pull request without a stored patch has no diff to show.
    expect(draftFileDiff({ raw, changedFiles: ['src/a.ts'] }, 'src/a.ts')).toEqual({ diff: '', warning: 'diff_unavailable' });
  });

  it('gives an empty diff and file_not_in_diff when the pull request no longer changes the file (AC-6)', () => {
    // A file outside the current diff and file list is reported by name in the editor.
    expect(draftFileDiff({ raw: A_TSX, changedFiles: ['src/a.tsx'] }, 'src/a.ts')).toEqual({ diff: '', warning: 'file_not_in_diff' });
  });
});

describe('lineWarnings: the expectation against the draft diff (AC-6)', () => {
  const expectation = (start_line: number, end_line: number) => draftExpectation(finding({ start_line, end_line }), 'must_find');

  it.each([
    ['inside the hunk', 11, 11],
    ['ending on the hunk\'s first line', 5, 10],
    ['starting on the hunk\'s last line', 12, 20],
  ])('gives no warning for a range %s', (_label, start, end) => {
    // A range that shares a line with a hunk can be saved as it is.
    expect(lineWarnings(expectation(start, end), parseUnifiedDiff(A))).toEqual([]);
  });

  it.each([
    ['ending one line before the hunk', 5, 9],
    ['starting one line after the hunk', 13, 15],
  ])('warns lines_outside_hunks for a range %s', (_label, start, end) => {
    // A range that touches no hunk of the file must be moved before Save.
    expect(lineWarnings(expectation(start, end), parseUnifiedDiff(A))).toEqual(['lines_outside_hunks']);
  });

  it('warns file_not_in_diff when the parsed diff has no such file', () => {
    // An expectation on a file the diff does not hold names the file.
    expect(lineWarnings(expectation(11, 11), parseUnifiedDiff(A_TSX))).toEqual(['file_not_in_diff']);
  });
});
