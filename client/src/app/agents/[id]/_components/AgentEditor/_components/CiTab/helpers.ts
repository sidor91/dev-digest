import type { CiInstallation, CiRun, Provider } from "@devdigest/shared";
import { newestFirst } from "@/lib/ci-runs";

/** Whether an agent on this provider can be exported to CI. The generated workflow runs the agent
    through OpenRouter only (AC-2). */
export function isCiEligible(provider: Provider): boolean {
  return provider === "openrouter";
}

/** The number of installations the server reports as active: the "Active in N repos" count (AC-52).
    An installation stays pending until a real review is collected, so the install PR's own running
    or artifact-missing run does not count even though it is the installation's last run. */
export function activeRepoCount(installations: CiInstallation[]): number {
  return installations.filter((installation) => installation.state === "active").length;
}

/** How many runs the tab lists (AC-56). */
export const RECENT_RUNS_LIMIT = 10;

/** The newest runs, newest first, at most {@link RECENT_RUNS_LIMIT} (AC-56). */
export function recentRuns(runs: CiRun[]): CiRun[] {
  return newestFirst(runs).slice(0, RECENT_RUNS_LIMIT);
}
