/* The grid of the "Where agents disagree" block: a header row of the multi-run's agents, then one
   row per cluster. Finding titles are untrusted model output and are shown as plain text. */
"use client";

import { useTranslations } from "next-intl";
import { SeverityBadge } from "@devdigest/ui";
import type { MultiRunCluster, MultiRunColumn, MultiRunTake } from "@devdigest/shared";
import { takeCells } from "./helpers";
import styles from "./DisagreeBlock.module.css";

interface DisagreeTableProps {
  labelledBy: string;
  columns: MultiRunColumn[];
  rows: MultiRunCluster[];
}

export function DisagreeTable({ labelledBy, columns, rows }: DisagreeTableProps) {
  const t = useTranslations("runs.conflicts");
  return (
    <div className={styles.scroll}>
      <table aria-labelledby={labelledBy} className={styles.table}>
        <thead>
          <tr>
            <th scope="col">{t("cluster")}</th>
            {columns.map((column) => (
              <th key={column.run_id} scope="col" title={column.agent_name}>
                {column.agent_name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((cluster) => (
            <tr key={cluster.key}>
              <th scope="row">
                <div className={styles.cluster}>
                  <span className={`mono ${styles.location}`}>
                    {t("location", { file: cluster.file, line: cluster.start_line })}
                  </span>
                  <span className={styles.clusterTitle}>{cluster.title}</span>
                </div>
              </th>
              {takeCells(cluster, columns).map((cell, index) => (
                <td key={columns[index]!.run_id}>{cell && <TakeCell take={cell.take} />}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** An agent's take on a cluster: its severity, or "did not flag", "failed" or "pending". */
function TakeCell({ take }: { take: MultiRunTake["take"] }) {
  const t = useTranslations("runs.conflicts");
  if (take === "did_not_flag") return <span className={styles.muted}>{t("didNotFlag")}</span>;
  if (take === "failed") return <span className={styles.muted}>{t("failed")}</span>;
  if (take === "pending") return <span className={styles.muted}>{t("pending")}</span>;
  return <SeverityBadge severity={take} />;
}
