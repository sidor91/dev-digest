import type { ImportEdge } from './index-rows.js';
import { CRITICAL_PATH_COUNT } from './limits.js';
import { isMigrationOrFixturePath, isStylesOrConstants, isTestPath } from './paths.js';

/** One Critical paths row before the model's reason is attached. */
export interface CriticalPath {
  path: string;
  /** Distinct indexed files that import this file (AC-30). */
  importers: number;
}

/**
 * The files AC-29 allows, in the given order. `eligibleRanked` is the facade's
 * junk-filtered ranking (tests, configs, declarations, migrations, fixtures
 * dropped), rank descending; this drops `styles.*` and `constants.*` names,
 * any test file that filter missed (decision 4), such as a root-level `test/`
 * folder, and migration and fixture files it missed, such as a root-level
 * `migrations/` or a plain `fixtures/` folder. The rank rule of the entry point (AC-33) reads the same list.
 */
export function criticalPathCandidates(eligibleRanked: readonly string[]): string[] {
  return eligibleRanked.filter(
    (path) => !isStylesOrConstants(path) && !isTestPath(path) && !isMigrationOrFixturePath(path),
  );
}

/**
 * The first 5 allowed files in rank order, each with the number of distinct
 * files that import it. A file importing itself is not counted.
 */
export function selectCriticalPaths(eligibleRanked: readonly string[], edges: readonly ImportEdge[]): CriticalPath[] {
  const importers = importersByFile(edges);
  return criticalPathCandidates(eligibleRanked)
    .slice(0, CRITICAL_PATH_COUNT)
    .map((path) => ({ path, importers: importers.get(path)?.size ?? 0 }));
}

function importersByFile(edges: readonly ImportEdge[]): Map<string, Set<string>> {
  const byFile = new Map<string, Set<string>>();
  for (const { from, to } of edges) {
    if (from === to) continue;
    const set = byFile.get(to) ?? new Set<string>();
    set.add(from);
    byFile.set(to, set);
  }
  return byFile;
}
