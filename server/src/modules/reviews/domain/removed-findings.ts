/**
 * Findings the review engine removed before saving, as the run trace records
 * them (`RunTrace.removed_findings`). Each one appears once, under the first
 * filter that removed it: the grounding gate runs before the later filters.
 */

export type RemovedFindingFilter = 'grounding' | 'out_of_scope' | 'repeated_critical';

/** The fields of a model finding that the trace keeps. */
interface FindingLocation {
  file: string;
  start_line: number;
  end_line: number;
  title: string;
  severity: 'CRITICAL' | 'WARNING' | 'SUGGESTION';
}

export interface RemovedFinding extends FindingLocation {
  filter: RemovedFindingFilter;
  reason: string;
}

/** The engine result's removal lists: grounding `dropped` and the later `filtered`. */
export interface EngineRemovals {
  dropped: { finding: FindingLocation; reason: string }[];
  filtered?: { finding: FindingLocation; filter: 'out_of_scope' | 'repeated_critical'; reason: string }[];
}

/** Every removed finding of a review, grounding drops first, then the filtered ones in engine order. */
export function removedFindings({ dropped, filtered = [] }: EngineRemovals): RemovedFinding[] {
  return [
    ...dropped.map(({ finding, reason }) => toRemoved(finding, 'grounding', reason)),
    ...filtered.map(({ finding, filter, reason }) => toRemoved(finding, filter, reason)),
  ];
}

function toRemoved(finding: FindingLocation, filter: RemovedFindingFilter, reason: string): RemovedFinding {
  const { file, start_line, end_line, title, severity } = finding;
  return { filter, file, start_line, end_line, title, severity, reason };
}
