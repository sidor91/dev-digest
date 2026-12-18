/* Columns mode of the multi-agent results page: one column per agent run in multi-run order,
   scrolling sideways when they do not fit (spec edge case "Many agents in Columns mode"). */
"use client";

import { useTranslations } from "next-intl";
import type { MultiRunColumn, MultiRunRead } from "@devdigest/shared";
import type { ClusterAction } from "@/lib/hooks/multi-run";
import { AgentColumn } from "./AgentColumn";
import styles from "./ColumnsView.module.css";

export interface ColumnsViewProps {
  run: Pick<MultiRunRead, "columns" | "clusters">;
  /** Failure text per finding id from the last Accept or Dismiss on it. */
  actionErrors: Record<string, string>;
  onOpenTrace: (column: MultiRunColumn) => void;
  onCancel: (column: MultiRunColumn) => void;
  onFindingAction: (findingId: string, action: ClusterAction) => void;
}

export function ColumnsView({
  run,
  actionErrors,
  onOpenTrace,
  onCancel,
  onFindingAction,
}: ColumnsViewProps) {
  const t = useTranslations("runs.results");
  if (run.columns.length === 0) return <p className={styles.empty}>{t("noColumns")}</p>;

  return (
    <div className={styles.columns}>
      {run.columns.map((column) => (
        <AgentColumn
          key={column.run_id}
          column={column}
          clusters={run.clusters}
          actionErrors={actionErrors}
          onOpenTrace={() => onOpenTrace(column)}
          onCancel={() => onCancel(column)}
          onFindingAction={onFindingAction}
        />
      ))}
    </div>
  );
}
