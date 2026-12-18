/* Display rules of the multi-agent results page (spec SPEC-2026-12-17-multi-agent-review). Pure,
   except the view mode, which reads and writes this browser's `localStorage`. */
import type { MultiRunCluster, MultiRunColumn, MultiRunFinding } from "@devdigest/shared";
import { isActiveRunStatus } from "@/lib/hooks/reviews";

export type ViewMode = "columns" | "tabs";

/** Where this browser remembers the last chosen results mode (AC-76). */
export const VIEW_MODE_STORAGE_KEY = "dd-multi-agent-view";

const VIEW_MODES: readonly ViewMode[] = ["columns", "tabs"];

function isViewMode(value: string | null): value is ViewMode {
  return VIEW_MODES.includes(value as ViewMode);
}

/** AC-76: the mode the user last chose in this browser, or Columns when none (or unreadable). */
export function readViewMode(): ViewMode {
  try {
    const stored = localStorage.getItem(VIEW_MODE_STORAGE_KEY);
    return isViewMode(stored) ? stored : "columns";
  } catch {
    return "columns";
  }
}

/** Remember the chosen mode; a storage that refuses the write is ignored. */
export function writeViewMode(mode: ViewMode): void {
  try {
    localStorage.setItem(VIEW_MODE_STORAGE_KEY, mode);
  } catch {
    /* private mode or quota: the choice lasts until the page closes */
  }
}

/** AC-51: the names of the other agents with a finding in the cluster that holds this finding,
    once each, in the multi-run order of the cluster's takes. Empty when it shares no cluster. */
export function alsoFoundBy(
  clusters: MultiRunCluster[],
  finding: Pick<MultiRunFinding, "id" | "run_id">,
): string[] {
  const home = clusters.find((c) => c.findings.some((f) => f.id === finding.id));
  if (!home) return [];
  const otherRuns = new Set(
    home.findings.filter((f) => f.run_id !== finding.run_id).map((f) => f.run_id),
  );
  return home.takes.filter((take) => otherRuns.has(take.run_id)).map((take) => take.agent_name);
}

/** A run's duration: seconds with one decimal under a minute, then minutes and whole seconds;
    null while the run has none. */
export function formatRunDuration(ms: number | null): string | null {
  if (ms == null) return null;
  const tenths = Math.round(ms / 100);
  if (tenths < 600) return `${(tenths / 10).toFixed(1)}s`;
  const totalSeconds = Math.round(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
}

/** AC-73: a failed run's saved reason, or `fallback` when it has none; null for any other status. */
export function failureReasonOf(column: MultiRunColumn, fallback: string): string | null {
  if (column.status !== "failed") return null;
  return column.error ?? fallback;
}

/** True while any agent run is `queued` or `running` (shows "Cancel all", AC-46 and AC-70). */
export function hasActiveRun(columns: MultiRunColumn[]): boolean {
  return columns.some((column) => isActiveRunStatus(column.status));
}
