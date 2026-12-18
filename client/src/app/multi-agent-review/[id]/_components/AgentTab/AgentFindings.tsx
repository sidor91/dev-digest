/* An agent tab's findings as `FindingCard`s (AC-54) with Accept and Dismiss for that finding only
   (AC-58), "Turn into eval case" for the finding's own agent (AC-59), "Also found by" (AC-51) and
   the failure of the last action on it. No Learn or "Reply to author" here (AC-60): the card
   offers neither. */
"use client";

import { useTranslations } from "next-intl";
import type { FindingActionKind, MultiRunCluster, MultiRunFinding } from "@devdigest/shared";
import { FindingCard } from "@/components/review-run/FindingCard";
import type { ClusterAction } from "@/lib/hooks/multi-run";
import { alsoFoundBy } from "../helpers";
import styles from "./AgentTab.module.css";

export interface AgentFindingsProps {
  findings: MultiRunFinding[];
  clusters: MultiRunCluster[];
  actionErrors: Record<string, string>;
  onFindingAction: (findingId: string, action: ClusterAction) => void;
}

export function AgentFindings({
  findings,
  clusters,
  actionErrors,
  onFindingAction,
}: AgentFindingsProps) {
  const t = useTranslations("runs");
  if (findings.length === 0) return <p className={styles.empty}>{t("column.noFindings")}</p>;

  return (
    <ul aria-label={t("tabs.findings")} className={styles.findings}>
      {findings.map((finding) => (
        <AgentFinding
          key={finding.id}
          finding={finding}
          alsoFoundBy={alsoFoundBy(clusters, finding)}
          actionError={actionErrors[finding.id]}
          onAction={(action) => onFindingAction(finding.id, action)}
        />
      ))}
    </ul>
  );
}

interface AgentFindingProps {
  finding: MultiRunFinding;
  alsoFoundBy: string[];
  actionError?: string;
  onAction: (action: ClusterAction) => void;
}

function AgentFinding({ finding, alsoFoundBy, actionError, onAction }: AgentFindingProps) {
  const t = useTranslations("runs.column");

  /** The card offers only Accept and Dismiss; any other kind is ignored. */
  function handleCardAction(action: FindingActionKind) {
    if (action === "accept" || action === "dismiss") onAction(action);
  }

  return (
    <li className={styles.finding}>
      <FindingCard f={finding} onAction={handleCardAction} evalAgent={{ id: finding.agent_id }} />
      {alsoFoundBy.length > 0 && (
        <span className={styles.alsoFound}>
          {t("alsoFoundBy", { agents: alsoFoundBy.join(", ") })}
        </span>
      )}
      {actionError && (
        <span role="alert" className={styles.error}>
          {t("actionFailed", { error: actionError })}
        </span>
      )}
    </li>
  );
}
