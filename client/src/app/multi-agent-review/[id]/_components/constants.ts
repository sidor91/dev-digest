import type { IconName } from "@devdigest/ui";
import type { MultiRunRunStatus } from "@devdigest/shared";

/** Badge colours and icon of each agent run status in a column. */
export const STATUS_TONE: Record<MultiRunRunStatus, { color: string; bg: string; icon: IconName }> =
  {
    queued: { color: "var(--text-muted)", bg: "var(--bg-hover)", icon: "Clock" },
    running: { color: "var(--accent)", bg: "var(--accent-bg)", icon: "RefreshCw" },
    done: { color: "var(--ok)", bg: "var(--ok-bg)", icon: "CheckCircle" },
    failed: { color: "var(--crit)", bg: "var(--crit-bg)", icon: "XCircle" },
    cancelled: { color: "var(--text-muted)", bg: "var(--bg-hover)", icon: "X" },
  };
