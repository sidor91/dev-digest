/* One agent run's column (AC-47): name, status, duration, cost, score ring once done, failure
   reason (AC-73), Cancel while active (AC-69), its own findings, count and "View trace". */
"use client";

import { useTranslations } from "next-intl";
import { CircularScore } from "@devdigest/ui";
import type { MultiRunCluster, MultiRunColumn } from "@devdigest/shared";
import type { ClusterAction } from "@/lib/hooks/multi-run";
import { alsoFoundBy, doneScore, failureReasonOf } from "../helpers";
import { CancelRunButton } from "../RunStatusMeta/CancelRunButton";
import { RunStatusMeta } from "../RunStatusMeta/RunStatusMeta";
import { FindingRow } from "./FindingRow";
import styles from "./ColumnsView.module.css";

export interface AgentColumnProps {
  column: MultiRunColumn;
  clusters: MultiRunCluster[];
  actionErrors: Record<string, string>;
  onOpenTrace: () => void;
  onCancel: () => void;
  onFindingAction: (findingId: string, action: ClusterAction) => void;
}

export function AgentColumn({
  column,
  clusters,
  actionErrors,
  onOpenTrace,
  onCancel,
  onFindingAction,
}: AgentColumnProps) {
  const t = useTranslations("runs");
  // The score ring appears once the run is done (AC-47).
  const score = doneScore(column);
  const reason = failureReasonOf(column, t("column.reviewFailed"));

  return (
    <section className={styles.column} aria-label={column.agent_name}>
      <header className={styles.header}>
        <div className={styles.headerText}>
          <h3 className={`${styles.name} ${styles.truncate}`} title={column.agent_name}>
            {column.agent_name}
          </h3>
          <RunStatusMeta column={column} className={styles.meta} />
        </div>
        {score != null && (
          <span role="img" aria-label={t("column.score", { score })}>
            <CircularScore score={score} size={36} stroke={3} />
          </span>
        )}
        <CancelRunButton column={column} onCancel={onCancel} />
      </header>
      {reason && <p className={styles.reason}>{reason}</p>}
      <ul className={styles.findings}>
        {column.findings.map((finding) => (
          <FindingRow
            key={finding.id}
            finding={finding}
            alsoFoundBy={alsoFoundBy(clusters, finding)}
            actionError={actionErrors[finding.id]}
            onAction={(action) => onFindingAction(finding.id, action)}
          />
        ))}
      </ul>
      <footer className={styles.footer}>
        <button type="button" className={styles.linkButton} onClick={onOpenTrace}>
          {t("viewTrace")}
        </button>
        <span>{t("column.findingsCount", { count: column.findings.length })}</span>
      </footer>
    </section>
  );
}
