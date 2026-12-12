/**
 * Changed line ranges of a file, read from the hunk headers of its stored
 * patch (plan D3). Only the numbers of `@@ -a[,b] +c[,d] @@` lines are read;
 * no patch text leaves this function, so no diff code can reach the model
 * through it (AC-24).
 */

/** Inclusive new-side line range. */
export interface LineRange {
  start: number;
  end: number;
}

// Anchored at the line start: hunk body lines begin with ' ', '+', '-' or '\',
// so a body line that contains header text is never read as a header.
const HUNK_HEADER = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;

/**
 * New-side ranges `[c, c + d - 1]` of every hunk header, in patch order.
 * `d` defaults to 1; `d = 0` (lines only deleted, or a deleted file) gives no
 * range. No patch gives no ranges.
 */
export function changedLineRanges(patch: string | null | undefined): LineRange[] {
  if (!patch) return [];
  const ranges: LineRange[] = [];
  for (const line of patch.split('\n')) {
    if (!line.startsWith('@@')) continue;
    const header = HUNK_HEADER.exec(line);
    if (!header) continue;
    const start = Number(header[1]);
    const count = header[2] === undefined ? 1 : Number(header[2]);
    if (count === 0) continue;
    ranges.push({ start, end: start + count - 1 });
  }
  return ranges;
}
