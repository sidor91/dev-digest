/* One agent run's tab (AC-54): score once done, summary, status (AC-48), duration, cost,
   "View trace", Cancel while active (AC-69), failure reason (AC-73), and its findings as cards.
   The summary is untrusted model output and is shown as plain text. */
"use client";

import { useTranslations } from "next-intl";
import { Badge, Button, CircularScore } from "@devdigest/ui";
import type { MultiRunCluster, MultiRunColumn } from "@devdigest/shared";
import { CostValue } from "@/components/review-run/CostValue/CostValue";
import type { ClusterAction } from "@/lib/hooks/multi-run";
import { isActiveRunStatus } from "@/lib/hooks/reviews";
import { STATUS_TONE } from "../ColumnsView/constants";
import { doneScore, failureReasonOf, formatRunDuration } from "../helpers";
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
  const tone = STATUS_TONE[column.status];
  const duration = formatRunDuration(column.duration_ms);
  const score = doneScore(column);
  const reason = failureReasonOf(column, t("column.reviewFailed"));
  const cancellable = isActiveRunStatus(column.status);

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
        <div className={styles.meta}>
          <Badge color={tone.color} bg={tone.bg} icon={tone.icon}>
            {t(`column.status.${column.status}`)}
          </Badge>
          {duration && <span className="tnum">{duration}</span>}
          <CostValue usd={column.cost_usd} estimated={column.cost_source === "estimated"} />
          <button type="button" className={styles.linkButton} onClick={onOpenTrace}>
            {t("viewTrace")}
          </button>
          {cancellable && (
            <Button
              type="button"
              kind="secondary"
              size="sm"
              aria-label={t("column.cancelAgent", { agent: column.agent_name })}
              onClick={onCancel}
            >
              {t("column.cancel")}
            </Button>
          )}
        </div>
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
