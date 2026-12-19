/* One agent run's tab (AC-54): score once done, summary, status (AC-48), duration, cost,
   "View trace", Cancel while active (AC-69), failure reason (AC-73), and its findings as cards.
   The summary is untrusted model output and is shown as plain text. */
"use client";

import { useTranslations } from "next-intl";
import { CircularScore } from "@devdigest/ui";
import type { MultiRunCluster, MultiRunColumn } from "@devdigest/shared";
import type { ClusterAction } from "@/lib/hooks/multi-run";
import { doneScore, failureReasonOf } from "../helpers";
import { CancelRunButton } from "../RunStatusMeta/CancelRunButton";
import { RunStatusMeta } from "../RunStatusMeta/RunStatusMeta";
import { AgentFindings } from "./AgentFindings";
import styles from "./AgentTab.module.css";

export interface AgentTabProps {
  column: MultiRunColumn;
  clusters: MultiRunCluster[];
  actionErrors: Record<string, string>;
  onOpenTrace: () => void;
  onCancel: () => void;
  onFindingAction: (findingId: string, action: ClusterAction) => void;
}

export function AgentTab({
  column,
  clusters,
  actionErrors,
  onOpenTrace,
  onCancel,
  onFindingAction,
}: AgentTabProps) {
  const t = useTranslations("runs");
  const score = doneScore(column);
  const reason = failureReasonOf(column, t("column.reviewFailed"));

  return (
    <div className={styles.tab}>
      <header className={styles.summaryCard}>
        {score != null && (
          <span role="img" aria-label={t("column.score", { score })}>
            <CircularScore score={score} size={44} stroke={3} />
          </span>
        )}
        <div className={styles.summaryText}>
          <h3 className={`${styles.name} ${styles.truncate}`} title={column.agent_name}>
            {column.agent_name}
          </h3>
          <p className={styles.summary}>{column.summary ?? t("tabs.noSummary")}</p>
        </div>
        <RunStatusMeta column={column} className={styles.meta}>
          <button type="button" className={styles.linkButton} onClick={onOpenTrace}>
            {t("viewTrace")}
          </button>
          <CancelRunButton column={column} onCancel={onCancel} />
        </RunStatusMeta>
      </header>
      {reason && <p className={styles.reason}>{reason}</p>}
      <AgentFindings
        findings={column.findings}
        clusters={clusters}
        actionErrors={actionErrors}
        onFindingAction={onFindingAction}
      />
    </div>
  );
}
