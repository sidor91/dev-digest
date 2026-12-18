/* One finding of a column as a compact row (plan A16): severity, title, file and line, the
   other agents that found it, and Accept and Dismiss for this finding only (AC-58). Finding text
   is untrusted model output and is shown as plain text. */
"use client";

import { useTranslations } from "next-intl";
import { SEV, SeverityBadge } from "@devdigest/ui";
import type { MultiRunFinding } from "@devdigest/shared";
import type { ClusterAction } from "@/lib/hooks/multi-run";
import styles from "./ColumnsView.module.css";

export interface FindingRowProps {
  finding: MultiRunFinding;
  /** Names of the other agents whose findings share this finding's cluster (AC-51). */
  alsoFoundBy: string[];
  /** The failure of the last Accept or Dismiss on this finding, if any. */
  actionError?: string;
  onAction: (action: ClusterAction) => void;
}

/** The action already saved on the finding, if any. */
function savedStatusOf(finding: MultiRunFinding): "accepted" | "dismissed" | null {
  if (finding.accepted_at != null) return "accepted";
  if (finding.dismissed_at != null) return "dismissed";
  return null;
}

export function FindingRow({ finding, alsoFoundBy, actionError, onAction }: FindingRowProps) {
  const t = useTranslations("runs.column");
  const location = t("fileLine", { file: finding.file, line: finding.start_line });
  const savedStatus = savedStatusOf(finding);
  const edgeColor = SEV[finding.severity]?.c ?? "var(--border)";

  return (
    <li className={styles.row} style={{ borderLeftColor: edgeColor }}>
      <div>
        <SeverityBadge severity={finding.severity} />
      </div>
      <span className={`${styles.rowTitle} ${styles.truncate}`} title={finding.title}>
        {finding.title}
      </span>
      <span className={`mono ${styles.location} ${styles.truncate}`} title={location}>
        {location}
      </span>
      {alsoFoundBy.length > 0 && (
        <span className={styles.alsoFound}>
          {t("alsoFoundBy", { agents: alsoFoundBy.join(", ") })}
        </span>
      )}
      <div className={styles.actions}>
        <button
          type="button"
          className={styles.actionButton}
          aria-pressed={savedStatus === "accepted"}
          onClick={() => onAction("accept")}
        >
          {t("accept")}
        </button>
        <button
          type="button"
          className={styles.actionButton}
          aria-pressed={savedStatus === "dismissed"}
          onClick={() => onAction("dismiss")}
        >
          {t("dismiss")}
        </button>
        {savedStatus && <span>{t(savedStatus)}</span>}
      </div>
      {actionError && (
        <span role="alert" className={styles.actionError}>
          {t("actionFailed", { error: actionError })}
        </span>
      )}
    </li>
  );
}
