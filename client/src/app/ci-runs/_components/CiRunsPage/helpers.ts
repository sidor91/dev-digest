import type { CiRun, CiVerdict } from "@devdigest/shared";

/** Placeholder for a value a run does not have (no cost, no counts, no title). */
export const NO_VALUE = "—";

const GITHUB_PREFIX = "https://github.com/";

/** The URL when it is a github.com link, else null. Run, PR and install URLs come from GitHub
    through the collector; the page links only to GitHub and shows everything else as text (AC-59). */
export function safeGithubUrl(url: string | null | undefined): string | null {
  return url?.startsWith(GITHUB_PREFIX) ? url : null;
}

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

/** Runs ordered by run time, newest first (AC-47). Returns a new array. */
export function newestFirst(runs: CiRun[]): CiRun[] {
  return [...runs].sort((a, b) => Date.parse(b.ran_at) - Date.parse(a.ran_at));
}

const VERDICT_COLORS: Record<CiVerdict, { color: string; bg: string }> = {
  passed: { color: "var(--ok)", bg: "var(--ok-bg)" },
  blocked: { color: "var(--crit)", bg: "var(--crit-bg)" },
  error: { color: "var(--warn)", bg: "var(--warn-bg)" },
  running: { color: "var(--text-secondary)", bg: "var(--bg-hover)" },
};

/** Badge colours of a verdict. */
export function verdictColors(verdict: CiVerdict): { color: string; bg: string } {
  return VERDICT_COLORS[verdict];
}
