/* "All findings" tab (AC-53): every cluster of the multi-run once, with Accept and Dismiss for the
   whole cluster (AC-55). */
"use client";

import { useTranslations } from "next-intl";
import type { MultiRunRead } from "@devdigest/shared";
import type { ClusterAction, ClusterActionResult } from "@/lib/hooks/multi-run";
import { clusterAgents } from "../helpers";
import { ClusterRow } from "./ClusterRow";
import styles from "./AllFindings.module.css";

export interface AllFindingsProps {
  run: Pick<MultiRunRead, "columns" | "clusters">;
  actionErrors: Record<string, string>;
  onClusterAction: (findingIds: string[], action: ClusterAction) => Promise<ClusterActionResult[]>;
}

export function AllFindings({ run, actionErrors, onClusterAction }: AllFindingsProps) {
  const t = useTranslations("runs.allFindings");
  if (run.clusters.length === 0) return <p className={styles.empty}>{t("empty")}</p>;

  const agentNames = new Map(run.columns.map((column) => [column.run_id, column.agent_name]));
  return (
    <div className={styles.list}>
      {run.clusters.map((cluster) => (
        <ClusterRow
          key={cluster.key}
          cluster={cluster}
          agents={clusterAgents(cluster, run.columns)}
          agentNames={agentNames}
          actionErrors={actionErrors}
          onAction={(action) =>
            onClusterAction(
              cluster.findings.map((finding) => finding.id),
              action,
            )
          }
        />
      ))}
    </div>
  );
}
