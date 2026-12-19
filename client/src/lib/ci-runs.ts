import type { CiRun, CiVerdict } from "@devdigest/shared";

/* CI run display rules shared by the CI Runs page and the agent CI tab. */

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
