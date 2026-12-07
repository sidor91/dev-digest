import type { BlastCallerRow, BlastResult } from '../../repo-intel/types.js';
import { classifyFile } from '../../reviews/domain/smart-diff/index.js';

/**
 * The blast radius map in the wire shape of the shared `BlastRadius`
 * contract. Declared here so the domain stays free of the shared package and
 * zod; the HTTP layer validates the result against the contract.
 */
export interface BlastMap {
  changed_symbols: { name: string; file: string; kind: string }[];
  downstream: {
    symbol: string;
    callers: { name: string; file: string; line: number }[];
    endpoints_affected: string[];
    crons_affected: string[];
  }[];
  summary: string;
}

export type BlastMapInput = Pick<BlastResult, 'changedSymbols' | 'callers' | 'factsByFile'>;

type FileFacts = NonNullable<BlastMapInput['factsByFile']>[string];

/**
 * Groups the facade's flat callers under the changed symbol they reach.
 * A caller in the symbol's own declaring file is not downstream of the change
 * and is dropped before grouping; callers in other changed files are kept.
 * Callers are ordered by rank, highest first, and symbols by their highest
 * caller rank; ties keep the facade order. A symbol's affected endpoints and
 * crons come only from the files of its kept callers, deduplicated in ranked
 * caller order, so the facts of a dropped caller's file are never added.
 * A caller in a test file (the smart-diff `tests` role) keeps its caller row,
 * but its file's endpoints and crons are skipped: repo-intel's
 * `extractEndpoints` records `app.inject` request objects in test files as
 * endpoints, so their facts are test requests, not affected routes. The fix
 * stays here because the indexer is not changed for the blast radius.
 */
export function mapBlastRadius(result: BlastMapInput): BlastMap {
  const changedNames = new Set(result.changedSymbols.map((s) => s.name));
  const declarations = new Set(result.changedSymbols.map((s) => declarationKey(s.name, s.file)));
  const callersBySymbol = groupBy(
    result.callers.filter(
      (c) => changedNames.has(c.viaSymbol) && !declarations.has(declarationKey(c.viaSymbol, c.file)),
    ),
    (c) => c.viaSymbol,
  );

  const ranked = [...callersBySymbol]
    .map(([symbol, callers]) => ({ symbol, callers: [...callers].sort(byRankDesc) }))
    .sort((a, b) => topRank(b.callers) - topRank(a.callers));

  const downstream = ranked.map(({ symbol, callers }) => ({
    symbol,
    callers: callers.map(toCallerRow),
    endpoints_affected: factsFromCallerFiles(callers, result.factsByFile, (f) => f.endpoints),
    crons_affected: factsFromCallerFiles(callers, result.factsByFile, (f) => f.crons),
  }));

  return {
    changed_symbols: result.changedSymbols.map(({ name, file, kind }) => ({ name, file, kind })),
    downstream,
    summary: summarize(result.changedSymbols.length, downstream),
  };
}

/**
 * The commit a map's `file:line` links should open. Caller lines come from the
 * indexed commit, so that sha wins whenever the index state records one; a
 * blank indexed sha falls back to the pull request head.
 */
export function linkShaFor(lastIndexedSha: string, headSha: string): string {
  return lastIndexedSha.trim() === '' ? headSha : lastIndexedSha;
}

/**
 * One-line header built from the finished `downstream`, so it always agrees
 * with the list: every changed symbol, every caller row shown, and the
 * endpoints and crons as a union across symbols (one endpoint reached through
 * two symbols counts once).
 */
function summarize(changedCount: number, downstream: BlastMap['downstream']): string {
  const callers = downstream.reduce((n, d) => n + d.callers.length, 0);
  const endpoints = new Set(downstream.flatMap((d) => d.endpoints_affected)).size;
  const crons = new Set(downstream.flatMap((d) => d.crons_affected)).size;
  return [
    count(changedCount, 'symbol'),
    count(callers, 'caller'),
    count(endpoints, 'endpoint'),
    count(crons, 'cron'),
  ].join(' \u00b7 ');
}

/** `1 caller`, but `0 callers` and `2 callers`. */
function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

/** Highest rank first; `sort` is stable, so equal ranks keep facade order. */
function byRankDesc(a: BlastCallerRow, b: BlastCallerRow): number {
  return b.rank - a.rank;
}

/** Rank of the first caller in a list already sorted by `byRankDesc`. */
function topRank(sortedCallers: BlastCallerRow[]): number {
  return sortedCallers[0]?.rank ?? 0;
}

/**
 * Unique facts of the callers' files, first seen first. A test file, a file
 * missing from `factsByFile`, or no `factsByFile` at all contributes nothing.
 */
function factsFromCallerFiles(
  callers: BlastCallerRow[],
  factsByFile: BlastMapInput['factsByFile'],
  pick: (facts: FileFacts) => string[],
): string[] {
  const unique = new Set<string>();
  for (const caller of callers) {
    if (isTestFile(caller.file)) continue;
    const facts = factsByFile?.[caller.file];
    if (facts) for (const fact of pick(facts)) unique.add(fact);
  }
  return [...unique];
}

/** The repository's test-file convention, shared with the smart diff. */
function isTestFile(path: string): boolean {
  return classifyFile(path) === 'tests';
}

function declarationKey(name: string, file: string): string {
  return `${file}\0${name}`;
}

function toCallerRow(caller: BlastCallerRow): { name: string; file: string; line: number } {
  return { name: caller.symbol, file: caller.file, line: caller.line };
}

function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const group = groups.get(k);
    if (group) group.push(item);
    else groups.set(k, [item]);
  }
  return groups;
}
