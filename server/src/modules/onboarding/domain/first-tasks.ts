import {
  FIRST_TASK_LIMIT,
  FIRST_TASK_TEXT_CHARS,
  SCAN_MAX_FILE_BYTES,
  SCAN_MAX_FILES,
  SCAN_MAX_TOTAL_BYTES,
} from './limits.js';
import { isTestPath } from './paths.js';
import type { TreeFile } from './run-files.js';

/**
 * First tasks (AC-47, AC-48): TODO and FIXME lines of the indexed non-test
 * source files at the tour commit, found without a model call.
 */

export type TaskMarker = 'TODO' | 'FIXME';

/** One marked line. */
export interface MarkerHit {
  path: string;
  /** 1-based line number. */
  line: number;
  marker: TaskMarker;
  /** The line from the marker on, trailing spaces trimmed, at most 200 characters. */
  text: string;
}

/**
 * The files to scan: indexed non-test files that are in the commit tree, in
 * the given rank order, each once. Files over `SCAN_MAX_FILE_BYTES` are
 * skipped; the selection stops at `SCAN_MAX_FILES` files or before the file
 * that would take the total past `SCAN_MAX_TOTAL_BYTES`.
 */
export function selectScanFiles(rankedPaths: readonly string[], tree: readonly TreeFile[]): string[] {
  const bytesOf = new Map(tree.map((file) => [file.path, file.bytes]));
  const selected: string[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const path of rankedPaths) {
    if (selected.length >= SCAN_MAX_FILES) break;
    if (seen.has(path)) continue;
    seen.add(path);
    const bytes = bytesOf.get(path);
    if (bytes === undefined || bytes > SCAN_MAX_FILE_BYTES || isTestPath(path)) continue;
    if (total + bytes > SCAN_MAX_TOTAL_BYTES) break;
    total += bytes;
    selected.push(path);
  }
  return selected;
}

/** Upper-case `TODO` or `FIXME` as a whole word; case-sensitive on purpose (AC-47). */
const MARKER = /\b(TODO|FIXME)\b/;

/**
 * Every line with a marker: its 1-based number, the first marker of the
 * line, and the line from that marker on, trailing spaces trimmed and cut to
 * `FIRST_TASK_TEXT_CHARS` characters (code points). A marker inside a string
 * literal counts too (a known false positive, spec Edge cases).
 */
export function scanMarkers(path: string, text: string): MarkerHit[] {
  const hits: MarkerHit[] = [];
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const match = MARKER.exec(line);
    if (match === null) continue;
    hits.push({
      path,
      line: index + 1,
      marker: match[1] as TaskMarker,
      text: cutChars(line.slice(match.index).trimEnd(), FIRST_TASK_TEXT_CHARS),
    });
  }
  return hits;
}

/** The first `max` code points of `text`, never splitting a surrogate pair. */
function cutChars(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = 0;
  for (let count = 0; count < max && end < text.length; count += 1) {
    const code = text.codePointAt(end)!;
    end += code > 0xffff ? 2 : 1;
  }
  return text.slice(0, end);
}

/**
 * At most `FIRST_TASK_LIMIT` tasks, by file rank descending (unranked files
 * last), then line ascending, then path for files of equal rank (AC-48).
 */
export function pickFirstTasks(hits: readonly MarkerHit[], rankOf: ReadonlyMap<string, number>): MarkerHit[] {
  const rank = (path: string) => rankOf.get(path) ?? -Infinity;
  return [...hits]
    .sort((a, b) => {
      const ra = rank(a.path);
      const rb = rank(b.path);
      if (ra !== rb) return rb > ra ? 1 : -1;
      if (a.path !== b.path) return a.path < b.path ? -1 : 1;
      return a.line - b.line;
    })
    .slice(0, FIRST_TASK_LIMIT);
}
