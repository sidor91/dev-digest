/* Estimate rules shared by the PR page agent picker and the Configure run page
   (spec SPEC-2026-12-17-multi-agent-review, AC-43 to AC-45). Pure: callers format the cost
   and the "no estimate" text themselves. */
import type { AgentEstimate } from "@devdigest/shared";

/** How many agent runs of one launch run at the same time (server run limit, AC-10). */
export const RUN_SLOTS = 4;

/** One agent's estimate as shown: an approximate time and, when known, a cost. */
export interface AgentEstimateLabel {
  time: string;
  costUsd: number | null;
}

/** A launch's estimated totals over the picked agents that have a time estimate. */
export interface LaunchEstimate {
  durationMs: number;
  /** Sum of the known cost estimates; null when no included agent has a known cost. */
  costUsd: number | null;
  /** Picked agents left out of the totals because they have no time estimate. */
  notIncluded: number;
}

/** "~6s", "~1m", "~2m 30s": whole seconds, at least one. */
export function formatEstimateDuration(ms: number): string {
  const totalSeconds = Math.max(1, Math.round(ms / 1000));
  if (totalSeconds < 60) return `~${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds > 0 ? `~${minutes}m ${seconds}s` : `~${minutes}m`;
}

type TimedEstimate = AgentEstimate & { duration_ms: number };

function hasTime(estimate: AgentEstimate | null | undefined): estimate is TimedEstimate {
  return estimate?.duration_ms != null;
}

/** AC-43: null means "no estimate"; a time without a cost when no run has a known cost. */
export function agentEstimateLabel(
  estimate: AgentEstimate | null | undefined,
): AgentEstimateLabel | null {
  if (!hasTime(estimate)) return null;
  return { time: formatEstimateDuration(estimate.duration_ms), costUsd: estimate.cost_usd };
}

/** The moment the last agent ends when each starts, in listed order, on the first slot that
    becomes free (ties go to the lower slot). */
function finishTime(durations: number[], slots: number): number {
  const freeAt: number[] = Array.from({ length: Math.max(1, slots) }, () => 0);
  let last = 0;
  for (const duration of durations) {
    const start = Math.min(...freeAt);
    const end = start + duration;
    freeAt[freeAt.indexOf(start)] = end;
    last = Math.max(last, end);
  }
  return last;
}

/** AC-44 and AC-45: null means "no estimate" (no picked agent has a time estimate). The cost
    leaves out the shared PR Intent cost. */
export function launchEstimate(
  picked: (AgentEstimate | null | undefined)[],
  slots = RUN_SLOTS,
): LaunchEstimate | null {
  const included = picked.filter(hasTime);
  if (included.length === 0) return null;
  const costs = included.flatMap((estimate) =>
    estimate.cost_usd == null ? [] : [estimate.cost_usd],
  );
  return {
    durationMs: finishTime(
      included.map((estimate) => estimate.duration_ms),
      slots,
    ),
    costUsd: costs.length > 0 ? costs.reduce((sum, cost) => sum + cost, 0) : null,
    notIncluded: picked.length - included.length,
  };
}
