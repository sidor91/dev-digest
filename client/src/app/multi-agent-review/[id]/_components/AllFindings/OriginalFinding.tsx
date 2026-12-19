/* One original finding of an expanded cluster (AC-53): its agent, severity, title, file and line,
   confidence, actual action status (AC-56), rationale and suggested fix, and the failure of the
   last action on it. Rationale and fix use the same Markdown rendering as `FindingCard`. */
"use client";

import { useTranslations } from "next-intl";
import { ConfidenceNum, Markdown, SeverityBadge } from "@devdigest/ui";
import type { MultiRunFinding } from "@devdigest/shared";
import { lineLabel } from "@/components/review-run/FindingCard/helpers";
import { findingActionStatus } from "../helpers";
import styles from "./AllFindings.module.css";

export interface OriginalFindingProps {
  finding: MultiRunFinding;
  agentName: string;
  actionError?: string;
}

export function OriginalFinding({ finding, agentName, actionError }: OriginalFindingProps) {
  const t = useTranslations("runs");
  const location = t("allFindings.location", { file: finding.file, lines: lineLabel(finding) });

  return (
    <li className={styles.original}>
      <div className={styles.originalHead}>
        <span className={`${styles.agent} ${styles.truncate}`} title={agentName}>
          {agentName}
        </span>
        <SeverityBadge severity={finding.severity} />
        <span className={styles.originalTitle}>{finding.title}</span>
      </div>
      <div className={styles.originalMeta}>
        <span className="mono">{location}</span>
        <ConfidenceNum value={finding.confidence} />
        <span className={styles.status}>
          {t(`allFindings.status.${findingActionStatus(finding)}`)}
        </span>
      </div>
      <div className={styles.prose}>
        <Markdown>{finding.rationale}</Markdown>
      </div>
      {finding.suggestion && (
        <div className={styles.suggestion}>
          <div className={styles.suggestionLabel}>{t("allFindings.suggestedFix")}</div>
          <div className={styles.prose}>
            <Markdown>{finding.suggestion}</Markdown>
          </div>
        </div>
      )}
      {actionError && (
        <p role="alert" className={styles.error}>
          {t("column.actionFailed", { error: actionError })}
        </p>
      )}
    </li>
  );
}
