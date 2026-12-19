/**
 * The clustering rule of a multi-run (spec SPEC-2026-12-17-multi-agent-review,
 * AC-23, AC-24, AC-26): two findings match when they are in the same file,
 * their line ranges share a line, and their titles are similar. Matching is
 * transitive, so clusters are the connected groups of matches.
 */
// Deliberate cross-module domain import: the file and inclusive line overlap is
// the ADR-0001 rule, and one source keeps eval scoring and clustering in step.
import { rangesMatch } from '../../../eval/domain/scoring.js';

export type Severity = 'CRITICAL' | 'WARNING' | 'SUGGESTION';

const SEVERITY_RANK: Record<Severity, number> = { CRITICAL: 3, WARNING: 2, SUGGESTION: 1 };

/** The higher of two severities, CRITICAL > WARNING > SUGGESTION. */
export function higherSeverity(a: Severity, b: Severity): Severity {
  return SEVERITY_RANK[b] > SEVERITY_RANK[a] ? b : a;
}

/** The fields of a saved finding that clustering reads. */
export interface ClusterFinding {
  id: string;
  /** The agent run that saved the finding. */
  run_id: string;
  severity: Severity;
  title: string;
  file: string;
  start_line: number;
  end_line: number;
}

export interface FindingCluster<F extends ClusterFinding = ClusterFinding> {
  /** The smallest finding id of the cluster, stable for the same set. */
  key: string;
  severity: Severity;
  title: string;
  file: string;
  start_line: number;
  end_line: number;
  /** Every original finding, in multi-run order, then start line, then id. */
  findings: F[];
}

const MIN_WORD_LENGTH = 3;

/** AC-24 words: lowercase runs of letters and digits, at least 3 characters long. */
export function titleWords(title: string): Set<string> {
  const runs = title.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return new Set(runs.filter((word) => word.length >= MIN_WORD_LENGTH));
}

/**
 * Jaccard similarity of at least 0.5, compared in integers
 * (2 * shared >= union) so the threshold is exact.
 */
function wordSetsSimilar(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  let shared = 0;
  for (const word of a) if (b.has(word)) shared += 1;
  const union = a.size + b.size - shared;
  return union > 0 && 2 * shared >= union;
}

/** AC-24: two titles are similar when their word sets have a Jaccard similarity of at least 0.5. */
export function titlesSimilar(a: string, b: string): boolean {
  return wordSetsSimilar(titleWords(a), titleWords(b));
}

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/** Disjoint-set roots over finding indexes. */
function createUnionFind(size: number) {
  const parent = Array.from({ length: size }, (_, index) => index);
  const find = (index: number): number => {
    let root = index;
    while (parent[root] !== root) root = parent[root]!;
    let node = index;
    while (parent[node] !== root) {
      const next = parent[node]!;
      parent[node] = root;
      node = next;
    }
    return root;
  };
  const union = (a: number, b: number) => {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA !== rootB) parent[rootB] = rootA;
  };
  return { find, union };
}

/** Index lists of findings grouped by matching, comparing pairs in the same file only. */
function connectedGroups(findings: readonly ClusterFinding[]): number[][] {
  const words = findings.map((finding) => titleWords(finding.title));
  const byFile = new Map<string, number[]>();
  findings.forEach((finding, index) => {
    const indexes = byFile.get(finding.file) ?? [];
    indexes.push(index);
    byFile.set(finding.file, indexes);
  });

  const sets = createUnionFind(findings.length);
  for (const indexes of byFile.values()) {
    for (let i = 0; i < indexes.length; i += 1) {
      for (let j = i + 1; j < indexes.length; j += 1) {
        const a = indexes[i]!;
        const b = indexes[j]!;
        if (rangesMatch(findings[a]!, findings[b]!) && wordSetsSimilar(words[a]!, words[b]!)) sets.union(a, b);
      }
    }
  }

  const groups = new Map<number, number[]>();
  findings.forEach((_, index) => {
    const root = sets.find(index);
    const group = groups.get(root) ?? [];
    group.push(index);
    groups.set(root, group);
  });
  return [...groups.values()];
}

/** AC-26 summary of one group whose findings are already in multi-run order. */
function summarize<F extends ClusterFinding>(ordered: F[]): FindingCluster<F> {
  const first = ordered[0]!;
  let titled = first;
  let start_line = first.start_line;
  let end_line = first.end_line;
  let key = first.id;
  for (const finding of ordered) {
    // The first finding of the highest severity wins the title: the order is
    // multi-run order, then start line, which is the AC-26 tie-break.
    if (SEVERITY_RANK[finding.severity] > SEVERITY_RANK[titled.severity]) titled = finding;
    start_line = Math.min(start_line, finding.start_line);
    end_line = Math.max(end_line, finding.end_line);
    if (finding.id < key) key = finding.id;
  }
  return {
    key,
    severity: titled.severity,
    title: titled.title,
    file: first.file,
    start_line,
    end_line,
    findings: ordered,
  };
}

/**
 * Clusters the saved findings of one multi-run (AC-23). Pass only that
 * multi-run's findings; `runOrder` lists its agent run ids in multi-run order.
 * Clusters come ordered by file, then start line, then key.
 */
export function clusterFindings<F extends ClusterFinding>(
  findings: readonly F[],
  runOrder: readonly string[],
): FindingCluster<F>[] {
  const position = new Map(runOrder.map((runId, index) => [runId, index]));
  const positionOf = (finding: ClusterFinding) => position.get(finding.run_id) ?? runOrder.length;
  const inRunOrder = (a: F, b: F) =>
    positionOf(a) - positionOf(b) || a.start_line - b.start_line || compareText(a.id, b.id);

  return connectedGroups(findings)
    .map((indexes) => summarize(indexes.map((index) => findings[index]!).sort(inRunOrder)))
    .sort(
      (a, b) => compareText(a.file, b.file) || a.start_line - b.start_line || compareText(a.key, b.key),
    );
}
