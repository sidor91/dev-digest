/* One agent run's column (AC-47): name, status, duration, cost, score ring once done, failure
   reason (AC-73), Cancel while active (AC-69), its own findings, count and "View trace". */
"use client";

import { useTranslations } from "next-intl";
import { Badge, Button, CircularScore } from "@devdigest/ui";
import type { MultiRunCluster, MultiRunColumn } from "@devdigest/shared";
import { CostValue } from "@/components/review-run/CostValue/CostValue";
import type { ClusterAction } from "@/lib/hooks/multi-run";
import { isActiveRunStatus } from "@/lib/hooks/reviews";
import { alsoFoundBy, failureReasonOf, formatRunDuration } from "../helpers";
import { STATUS_TONE } from "./constants";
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
  const tone = STATUS_TONE[column.status];
  const duration = formatRunDuration(column.duration_ms);
  // The score ring appears once the run is done (AC-47).
  const score = column.status === "done" ? column.score : null;
  const reason = failureReasonOf(column, t("column.reviewFailed"));
  const cancellable = isActiveRunStatus(column.status);

  return (
    <section className={styles.column} aria-label={column.agent_name}>
      <header className={styles.header}>
        <div className={styles.headerText}>
          <h3 className={`${styles.name} ${styles.truncate}`} title={column.agent_name}>
            {column.agent_name}
          </h3>
          <div className={styles.meta}>
            <Badge color={tone.color} bg={tone.bg} icon={tone.icon}>
              {t(`column.status.${column.status}`)}
            </Badge>
            {duration && <span className="tnum">{duration}</span>}
            <CostValue usd={column.cost_usd} estimated={column.cost_source === "estimated"} />
          </div>
        </div>
        {score != null && (
          <span role="img" aria-label={t("column.score", { score })}>
            <CircularScore score={score} size={36} stroke={3} />
          </span>
        )}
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
