import type { CiInstallation, CiRun, Provider } from "@devdigest/shared";
import { newestFirst } from "@/app/ci-runs/_components/CiRunsPage/helpers";

/** Whether an agent on this provider can be exported to CI. The generated workflow runs the agent
    through OpenRouter only (AC-2). */
export function isCiEligible(provider: Provider): boolean {
  return provider === "openrouter";
}

/** The number of installations that have at least one collected run: the "Active in N repos" count
    (AC-52). An installation without a run yet is still pending. */
export function activeRepoCount(installations: CiInstallation[]): number {
  return installations.filter((installation) => installation.last_run !== null).length;
}

/** How many runs the tab lists (AC-56). */
export const RECENT_RUNS_LIMIT = 10;

/** The newest runs, newest first, at most {@link RECENT_RUNS_LIMIT} (AC-56). */
export function recentRuns(runs: CiRun[]): CiRun[] {
  return newestFirst(runs).slice(0, RECENT_RUNS_LIMIT);
}
