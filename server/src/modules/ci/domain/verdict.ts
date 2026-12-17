import type { CiFailOn, CiVerdict } from './constants.js';

/**
 * Lowest severity rank that trips the gate per "Fail CI on" level
 * (SUGGESTION 1, WARNING 2, CRITICAL 3). Equal to reviewer-core
 * `FAIL_ON_MIN_RANK`, which the runner uses for its exit code; the domain
 * cannot import reviewer-core, so `server/test/ci-verdict.test.ts` pins them equal.
 */
export const CI_FAIL_ON_MIN_RANK: Record<CiFailOn, number> = {
  never: Number.POSITIVE_INFINITY,
  critical: 3,
  warning: 2,
  any: 1,
};

/** Severity counts from an accepted artifact; a missing count is zero. */
export interface SeverityCounts {
  critical?: number | null;
  warning?: number | null;
  suggestion?: number | null;
}

function gateTripped(counts: SeverityCounts, failOn: CiFailOn): boolean {
  const min = CI_FAIL_ON_MIN_RANK[failOn];
  const ranked: [number, number | null | undefined][] = [
    [3, counts.critical],
    [2, counts.warning],
    [1, counts.suggestion],
  ];
  return ranked.some(([rank, count]) => rank >= min && (count ?? 0) > 0);
}

/**
 * Verdict of a completed run whose artifact was accepted (AC-41): `blocked`
 * when the counts trip the installation's level, even though the run then
 * failed; `passed` when they do not and GitHub reports `success`; `error`
 * otherwise (failure, cancellation, timeout).
 */
export function ciVerdict(input: {
  counts: SeverityCounts;
  failOn: CiFailOn;
  conclusion: string | null;
}): Exclude<CiVerdict, 'running'> {
  if (gateTripped(input.counts, input.failOn)) return 'blocked';
  return input.conclusion === 'success' ? 'passed' : 'error';
}
