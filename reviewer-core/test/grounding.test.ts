import { describe, expect, it } from 'vitest';
import type { Finding, UnifiedDiff } from '@devdigest/shared';
import { groundFindings } from '../src/grounding.js';

/**
 * The citation grounding gate's range check: a diff-finding is kept only when
 * its [start_line, end_line] range shares a line with a hunk of its file. The
 * range comes from the model, so its length must not decide how long the
 * check takes.
 */

// One file whose hunks cover new-side lines 10 to 12 and 20 to 21.
const DIFF: UnifiedDiff = {
  raw: '',
  files: [
    {
      path: 'src/a.ts',
      additions: 2,
      deletions: 0,
      hunks: [
        { file: 'src/a.ts', oldStart: 10, oldLines: 2, newStart: 10, newLines: 3, newLineNumbers: [10, 11, 12] },
        { file: 'src/a.ts', oldStart: 19, oldLines: 1, newStart: 20, newLines: 2, newLineNumbers: [20, 21] },
      ],
    },
  ],
};

function finding(start_line: number, end_line: number): Finding {
  return {
    id: `f-${start_line}-${end_line}`,
    severity: 'WARNING',
    category: 'bug',
    title: 'A finding',
    file: 'src/a.ts',
    start_line,
    end_line,
    rationale: 'Because.',
    confidence: 0.8,
  };
}

const kept = (start: number, end: number) => groundFindings([finding(start, end)], DIFF).kept.length === 1;

describe('groundFindings range check', () => {
  it.each([
    { name: 'ends on the first hunk line', start: 1, end: 10, keep: true },
    { name: 'ends one line before the first hunk', start: 1, end: 9, keep: false },
    { name: 'starts on the last line of a hunk', start: 12, end: 15, keep: true },
    { name: 'lies between two hunks', start: 13, end: 19, keep: false },
    { name: 'starts one line after the last hunk', start: 22, end: 30, keep: false },
    { name: 'covers a whole hunk from outside', start: 5, end: 25, keep: true },
    { name: 'is given in reverse order around a hunk line', start: 21, end: 13, keep: true },
    { name: 'is given in reverse order between hunks', start: 19, end: 13, keep: false },
  ])('keeps a finding whose range $name: $keep', ({ start, end, keep }) => {
    // A finding is kept exactly when its range shares a line with a hunk.
    expect(kept(start, end)).toBe(keep);
  });

  it.each([
    { name: 'starts after every hunk', start: 22, keep: false },
    { name: 'starts before a hunk', start: 1, keep: true },
  ])('checks a range that $name and ends at the largest safe integer within 10 ms', ({ start, keep }) => {
    const startedAt = performance.now();
    const result = kept(start, Number.MAX_SAFE_INTEGER);
    const elapsed = performance.now() - startedAt;

    // The decision is the same as for a short range: kept only when a hunk line lies inside.
    expect(result).toBe(keep);
    // The check does not walk the range line by line, so its length does not matter.
    expect(elapsed).toBeLessThan(10);
  });
});
