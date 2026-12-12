import { criticalPathCandidates } from './critical-paths.js';
import type { EndpointFile, ImportEdge, RankedFile } from './index-rows.js';
import { READING_PATH_LENGTH } from './limits.js';
import { folderDepth, isEntryName, isTestPath } from './paths.js';

/** The rule that chose the primary entry point (AC-31, AC-32, AC-33). */
export type EntryRule = 'name' | 'endpoint' | 'rank';

/**
 * The rule that matched first and all its candidates in that rule's order.
 * `candidates[0]` is the primary entry point; the rest continue the reading
 * path when the walk ends early (AC-35).
 */
export interface PrimaryEntry {
  rule: EntryRule;
  candidates: string[];
}

export interface PrimaryEntryInput {
  /** Every ranked indexed file. */
  ranked: readonly RankedFile[];
  /** The facade's junk-filtered ranking, rank descending (see `criticalPathCandidates`). */
  eligibleRanked: readonly string[];
  /** Indexed files with endpoint facts. */
  endpointFiles: readonly EndpointFile[];
}

/**
 * Chooses the rule that starts the Guided reading path; the first rule with a
 * candidate wins:
 * 1. name: non-test files named `app`, `server`, `main`, or `index`, by
 *    folder count ascending, then rank descending, then path;
 * 2. endpoint: non-test files with endpoint facts, by rank descending, then path;
 * 3. rank: the files Critical paths allows (AC-29), in rank order.
 * Returns null when no rule has a candidate (AC-40).
 */
export function choosePrimaryEntry({ ranked, eligibleRanked, endpointFiles }: PrimaryEntryInput): PrimaryEntry | null {
  const byRank = byRankDesc(rankMap(ranked));

  const named = ranked
    .map((file) => file.path)
    .filter((path) => isEntryName(path) && !isTestPath(path))
    .sort((a, b) => folderDepth(a) - folderDepth(b) || byRank(a, b));
  if (named.length > 0) return { rule: 'name', candidates: unique(named) };

  const withEndpoints = endpointFiles
    .filter((file) => file.endpoints.length > 0 && !isTestPath(file.path))
    .map((file) => file.path)
    .sort(byRank);
  if (withEndpoints.length > 0) return { rule: 'endpoint', candidates: unique(withEndpoints) };

  const allowed = criticalPathCandidates(eligibleRanked);
  if (allowed.length > 0) return { rule: 'rank', candidates: unique(allowed) };

  return null;
}

/** Path → rank. A path listed twice keeps its first rank. */
export function rankMap(ranked: readonly RankedFile[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const { path, rank } of ranked) if (!map.has(path)) map.set(path, rank);
  return map;
}

/** Rank descending, unranked files last, then path ascending. */
function byRankDesc(rankOf: ReadonlyMap<string, number>): (a: string, b: string) => number {
  return (a, b) => {
    const diff = (rankOf.get(b) ?? -Infinity) - (rankOf.get(a) ?? -Infinity);
    if (diff !== 0 && !Number.isNaN(diff)) return diff;
    return a < b ? -1 : a > b ? 1 : 0;
  };
}

function unique(paths: readonly string[]): string[] {
  return [...new Set(paths)];
}

/**
 * The Guided reading path: a breadth-first walk along the import graph from
 * `entry.candidates[0]`, taking the files each listed file imports in rank
 * descending order (path ascending on ties), each file once, up to 8 files
 * (AC-34). Imports are followed whatever their kind. When the walk ends
 * before 8 files, it continues from the next candidate of the same rule that
 * is not listed yet, until the path has 8 files or no candidate is left
 * (AC-35). Empty without an entry (AC-40).
 */
export function buildReadingPath(
  entry: PrimaryEntry | null,
  edges: readonly ImportEdge[],
  rankOf: ReadonlyMap<string, number>,
): string[] {
  if (entry === null) return [];
  const importsOf = importsByFile(edges, rankOf);
  const listed: string[] = [];
  const seen = new Set<string>();

  const list = (path: string): boolean => {
    if (seen.has(path) || listed.length >= READING_PATH_LENGTH) return false;
    seen.add(path);
    listed.push(path);
    return true;
  };

  for (const start of entry.candidates) {
    if (listed.length >= READING_PATH_LENGTH) break;
    if (!list(start)) continue;
    const queue = [start];
    for (let head = 0; head < queue.length && listed.length < READING_PATH_LENGTH; head += 1) {
      for (const next of importsOf.get(queue[head]!) ?? []) {
        if (list(next)) queue.push(next);
      }
    }
  }
  return listed;
}

/** Each file's distinct imports, self-imports dropped, in rank order. */
function importsByFile(edges: readonly ImportEdge[], rankOf: ReadonlyMap<string, number>): Map<string, string[]> {
  const sets = new Map<string, Set<string>>();
  for (const { from, to } of edges) {
    if (from === to) continue;
    const set = sets.get(from) ?? new Set<string>();
    set.add(to);
    sets.set(from, set);
  }
  const order = byRankDesc(rankOf);
  return new Map([...sets].map(([from, tos]) => [from, [...tos].sort(order)]));
}
