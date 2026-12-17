import type { RemovedFinding, RemovedFindingFilter } from "@devdigest/shared";

/** The order the groups appear in: the engine runs the filters in this order. */
export const FILTER_ORDER: RemovedFindingFilter[] = [
  "grounding",
  "out_of_scope",
  "repeated_critical",
];

export interface RemovedGroup {
  filter: RemovedFindingFilter;
  items: RemovedFinding[];
}

/** Group removed findings by the filter that removed them; a filter with none gets no group. */
export function groupRemovedByFilter(removed: RemovedFinding[]): RemovedGroup[] {
  return FILTER_ORDER.map((filter) => ({
    filter,
    items: removed.filter((item) => item.filter === filter),
  })).filter((group) => group.items.length > 0);
}

/** "file:start" for a one-line finding, "file:start-end" otherwise. */
export function formatLocation(item: RemovedFinding): string {
  const range =
    item.end_line === item.start_line
      ? `${item.start_line}`
      : `${item.start_line}-${item.end_line}`;
  return `${item.file}:${range}`;
}
