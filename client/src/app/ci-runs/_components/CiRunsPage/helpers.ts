import type { CiRun } from "@devdigest/shared";

/** Placeholder for a value a run does not have (no cost, no counts, no title). */
export const NO_VALUE = "—";

/** Dollars with two decimals; four under one cent so a cheap run is not shown as $0.00. */
export function formatCost(usd: number | null): string {
  if (usd == null) return NO_VALUE;
  return `$${usd.toFixed(usd > 0 && usd < 0.01 ? 4 : 2)}`;
}

/** Whole seconds under a minute, then "2m 5s". */
export function formatDuration(seconds: number | null): string {
  if (seconds == null) return NO_VALUE;
  const total = Math.round(seconds);
  if (total < 60) return `${total}s`;
  return `${Math.floor(total / 60)}m ${total % 60}s`;
}

export type FindingSeverity = "CRITICAL" | "WARNING" | "SUGGESTION";

/** The severities a run reported findings for, most severe first. A run without counts (error,
    running) has none. */
export function findingCounts(run: CiRun): { severity: FindingSeverity; count: number }[] {
  const all: { severity: FindingSeverity; count: number | null }[] = [
    { severity: "CRITICAL", count: run.critical },
    { severity: "WARNING", count: run.warning },
    { severity: "SUGGESTION", count: run.suggestion },
  ];
  return all.flatMap(({ severity, count }) => (count ? [{ severity, count }] : []));
}
