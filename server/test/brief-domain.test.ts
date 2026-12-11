import { describe, it, expect } from 'vitest';
import { changedLineRanges } from '../src/modules/brief/domain/changed-ranges.js';
import {
  checkBriefOutput,
  type BriefRiskDraft,
  type OutputCheckFacts,
  type ReviewFocusDraft,
} from '../src/modules/brief/domain/output-check.js';
import { isOutOfDate } from '../src/modules/brief/domain/freshness.js';

// ---------------------------------------------------------------------------
// Changed line ranges from hunk headers (AC-24, plan D3)
// ---------------------------------------------------------------------------

describe('changedLineRanges', () => {
  it('reads the new-side range of a +c,d header', () => {
    const patch = '@@ -10,3 +10,4 @@\n   port: 3000,\n+  stripeKey: "x",\n   redisUrl: x,';
    expect(changedLineRanges(patch)).toEqual([{ start: 10, end: 13 }]);
  });

  it('reads a +c header without a count as one line', () => {
    expect(changedLineRanges('@@ -7 +7 @@\n-old\n+new')).toEqual([{ start: 7, end: 7 }]);
  });

  it('gives no range for a +c,0 header (lines only deleted)', () => {
    expect(changedLineRanges('@@ -5,2 +4,0 @@\n-a\n-b')).toEqual([]);
  });

  it('gives no range for a deleted file', () => {
    expect(changedLineRanges('@@ -1,3 +0,0 @@\n-a\n-b\n-c')).toEqual([]);
  });

  it('reads every hunk header in order', () => {
    const patch = [
      '@@ -1,2 +1,3 @@ export function a() {',
      ' a',
      '+b',
      ' c',
      '@@ -40,5 +41,6 @@ class B {',
      ' x',
      '+y',
      '@@ -100 +102,2 @@',
      '+z',
    ].join('\n');
    expect(changedLineRanges(patch)).toEqual([
      { start: 1, end: 3 },
      { start: 41, end: 46 },
      { start: 102, end: 103 },
    ]);
  });

  it('gives no range without a patch', () => {
    expect(changedLineRanges(null)).toEqual([]);
    expect(changedLineRanges(undefined)).toEqual([]);
    expect(changedLineRanges('')).toEqual([]);
  });

  it('skips metadata lines and reads CRLF patches', () => {
    const patch = [
      'diff --git a/src/a.ts b/src/a.ts',
      'index 1111111..2222222 100644',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -3,2 +3,3 @@',
      ' a',
      '+b',
      '\\ No newline at end of file',
    ].join('\r\n');
    expect(changedLineRanges(patch)).toEqual([{ start: 3, end: 5 }]);
  });

  it('does not read a body line that contains a header as a header', () => {
    const patch = [
      '@@ -1,2 +1,2 @@',
      '+@@ -900,1 +900,9 @@',
      '-  @@ -800 +800,4 @@',
      ' @@ -700 +700,4 @@',
    ].join('\n');
    expect(changedLineRanges(patch)).toEqual([{ start: 1, end: 2 }]);
  });

  it('returns only numbers, no patch text', () => {
    const ranges = changedLineRanges('@@ -1 +1,2 @@\n+SECRET_BODY_MARKER\n+x');
    expect(JSON.stringify(ranges)).not.toContain('SECRET_BODY_MARKER');
    for (const r of ranges) expect(Object.keys(r).sort()).toEqual(['end', 'start']);
  });
});

// ---------------------------------------------------------------------------
// Output checks (AC-31 to AC-35, plan D7)
// ---------------------------------------------------------------------------

const facts: OutputCheckFacts = {
  changedFiles: [
    { path: 'src/a.ts', ranges: [{ start: 10, end: 13 }, { start: 40, end: 42 }] },
    { path: 'src/b.ts', ranges: [] }, // no patch (binary, too large, or seeded)
    { path: 'src/d.ts', ranges: [{ start: 1, end: 2 }, { start: 10, end: 12 }] },
    { path: 'src/e.ts', ranges: [] }, // no patch and no finding
    { path: 'src/unlisted.ts', ranges: [{ start: 1, end: 5 }] }, // past the listed prefix
  ],
  listedChangedFiles: ['src/a.ts', 'src/b.ts', 'src/d.ts', 'src/e.ts'],
  listedCallerFiles: ['lib/caller.ts'],
  findings: [
    { file: 'src/a.ts', line: 25 },
    { file: 'src/b.ts', line: 20 },
    { file: 'other/finding.ts', line: 7 },
  ],
};

const risk = (title: string, file_refs: string[]): BriefRiskDraft => ({
  kind: 'correctness',
  title,
  explanation: `why ${title}`,
  severity: 'medium',
  file_refs,
});
const focus = (file: string, line: number, reason = `${file}:${line}`): ReviewFocusDraft => ({ file, line, reason });
const risksOf = (risks: BriefRiskDraft[]) => checkBriefOutput({ risks, review_focus: [] }, facts).risks;
const focusOf = (items: ReviewFocusDraft[]) => checkBriefOutput({ risks: [], review_focus: items }, facts).review_focus;

describe('risk file references (AC-31)', () => {
  it('keeps changed files of the pull request, listed or not, and listed caller files', () => {
    const [kept] = risksOf([risk('r', ['src/a.ts', 'src/unlisted.ts', 'lib/caller.ts'])]);
    expect(kept?.file_refs).toEqual(['src/a.ts', 'src/unlisted.ts', 'lib/caller.ts']);
  });

  it('drops refs that are not exactly a changed or caller file', () => {
    const [kept] = risksOf([
      risk('r', ['src/a.ts', './src/a.ts', 'SRC/A.ts', 'src', 'src/', 'lib/unknown.ts', 'other/finding.ts', ' src/a.ts']),
    ]);
    expect(kept?.file_refs).toEqual(['src/a.ts']);
  });

  it('keeps a file named twice in one risk once', () => {
    const [kept] = risksOf([risk('r', ['lib/caller.ts', 'src/a.ts', 'lib/caller.ts', 'src/a.ts'])]);
    expect(kept?.file_refs).toEqual(['lib/caller.ts', 'src/a.ts']);
  });

  it('drops a risk with no file reference left and keeps the other fields', () => {
    const out = risksOf([risk('gone', ['./src/a.ts', 'nope.ts']), risk('empty', []), risk('kept', ['src/d.ts'])]);
    expect(out).toEqual([risk('kept', ['src/d.ts'])]);
  });
});

describe('review focus files (AC-32)', () => {
  it('keeps an item on a changed file listed to the model', () => {
    expect(focusOf([focus('src/a.ts', 11)])).toEqual([focus('src/a.ts', 11)]);
  });

  it('drops an item on a changed file past the listed prefix, a caller file, or an unknown file', () => {
    expect(
      focusOf([focus('src/unlisted.ts', 2), focus('lib/caller.ts', 1), focus('nope.ts', 1), focus('other/finding.ts', 7)]),
    ).toEqual([]);
  });

  it('drops an item whose path differs in case, has a leading ./, or names a directory', () => {
    expect(focusOf([focus('./src/a.ts', 11), focus('SRC/a.ts', 11), focus('src', 11), focus('src/', 11)])).toEqual([]);
  });
});

describe('review focus lines (AC-33)', () => {
  it('keeps a line inside a changed range, including both ends', () => {
    const items = [focus('src/a.ts', 10), focus('src/a.ts', 12), focus('src/a.ts', 13), focus('src/a.ts', 42)];
    expect(focusOf(items)).toEqual(items);
  });

  it('keeps a start line of a latest-review finding in that file', () => {
    expect(focusOf([focus('src/a.ts', 25), focus('src/b.ts', 20)])).toEqual([focus('src/a.ts', 25), focus('src/b.ts', 20)]);
  });

  it('moves a line outside them to the nearest changed or finding line', () => {
    expect(focusOf([focus('src/a.ts', 16, 'near range end')])).toEqual([focus('src/a.ts', 13, 'near range end')]);
    expect(focusOf([focus('src/a.ts', 33, 'near next range')])).toEqual([focus('src/a.ts', 40, 'near next range')]);
    expect(focusOf([focus('src/a.ts', 27, 'near finding')])).toEqual([focus('src/a.ts', 25, 'near finding')]);
  });

  it('moves to the lower line on a tie', () => {
    // 13 and 25 are both 6 away from 19; 2 and 10 are both 4 away from 6.
    expect(focusOf([focus('src/a.ts', 19, 'x')])).toEqual([focus('src/a.ts', 13, 'x')]);
    expect(focusOf([focus('src/d.ts', 6, 'y')])).toEqual([focus('src/d.ts', 2, 'y')]);
  });

  it('moves a line before the first or after the last valid line to that line', () => {
    expect(focusOf([focus('src/a.ts', 0, 'z')])).toEqual([focus('src/a.ts', 10, 'z')]);
    expect(focusOf([focus('src/a.ts', 900, 'w')])).toEqual([focus('src/a.ts', 42, 'w')]);
  });

  it('moves an item on a file without a patch to its finding line', () => {
    expect(focusOf([focus('src/b.ts', 3, 'v')])).toEqual([focus('src/b.ts', 20, 'v')]);
  });
});

describe('review focus without valid lines (AC-34)', () => {
  it('drops an item whose file has no changed range and no finding', () => {
    expect(focusOf([focus('src/e.ts', 1)])).toEqual([]);
  });

  it('does not use a finding of another file', () => {
    expect(focusOf([focus('src/e.ts', 7)])).toEqual([]);
  });
});

describe('caps and duplicates (AC-35)', () => {
  it('keeps the first 5 risks in the model order', () => {
    const risks = ['1', '2', '3', '4', '5', '6'].map((n) => risk(n, ['src/a.ts']));
    expect(risksOf(risks).map((r) => r.title)).toEqual(['1', '2', '3', '4', '5']);
  });

  it('counts the risk cap after dropping risks without refs', () => {
    const risks = [risk('bad', ['nope.ts']), ...['1', '2', '3', '4', '5', '6'].map((n) => risk(n, ['src/d.ts']))];
    expect(risksOf(risks).map((r) => r.title)).toEqual(['1', '2', '3', '4', '5']);
  });

  it('keeps the first 6 review focus items in the model order', () => {
    const items = [10, 11, 12, 13, 40, 41, 42].map((line) => focus('src/a.ts', line));
    expect(focusOf(items).map((f) => f.line)).toEqual([10, 11, 12, 13, 40, 41]);
  });

  it('counts the focus cap after dropping items', () => {
    const items = [focus('nope.ts', 1), focus('src/e.ts', 1), ...[10, 11, 12, 13, 40, 41, 42].map((l) => focus('src/a.ts', l))];
    expect(focusOf(items).map((f) => f.line)).toEqual([10, 11, 12, 13, 40, 41]);
  });

  it('keeps only the first item that ends on the same file and line after moving', () => {
    const items = [
      focus('src/a.ts', 13, 'first'),
      focus('src/a.ts', 16, 'moved onto 13'),
      focus('src/d.ts', 1, 'other file'),
      focus('src/a.ts', 13, 'repeat'),
      ...[10, 11, 12, 40, 41].map((l) => focus('src/a.ts', l, `l${l}`)),
    ];
    expect(focusOf(items)).toEqual([
      focus('src/a.ts', 13, 'first'),
      focus('src/d.ts', 1, 'other file'),
      focus('src/a.ts', 10, 'l10'),
      focus('src/a.ts', 11, 'l11'),
      focus('src/a.ts', 12, 'l12'),
      focus('src/a.ts', 40, 'l40'),
    ]);
  });

  it('checks risks and focus items independently in one call', () => {
    const out = checkBriefOutput(
      { risks: [risk('r', ['src/a.ts'])], review_focus: [focus('src/a.ts', 16, 'x')] },
      facts,
    );
    expect(out).toEqual({ risks: [risk('r', ['src/a.ts'])], review_focus: [focus('src/a.ts', 13, 'x')] });
  });
});

// ---------------------------------------------------------------------------
// Out of date (AC-13 rule)
// ---------------------------------------------------------------------------

describe('isOutOfDate', () => {
  it('is true when the pull request head differs from the brief head', () => {
    expect(isOutOfDate('b2c3d4e5f6a1', 'a1b2c3d4e5f6')).toBe(true);
  });

  it('is false when the heads are the same', () => {
    expect(isOutOfDate('a1b2c3d4e5f6', 'a1b2c3d4e5f6')).toBe(false);
  });
});
