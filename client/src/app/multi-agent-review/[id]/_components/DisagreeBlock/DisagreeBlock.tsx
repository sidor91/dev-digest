/* "Where agents disagree" (AC-61 to AC-63): one row per cluster with one cell per agent of the
   multi-run showing its take, and a "Show only conflicts" switch that is off when the page opens.
   The takes and the conflict flag are the server's (AC-27, AC-28); cells carry no explanation text. */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import type { MultiRunCluster, MultiRunColumn } from "@devdigest/shared";
import { DisagreeTable } from "./DisagreeTable";
import { visibleRows } from "./helpers";
import styles from "./DisagreeBlock.module.css";

export interface DisagreeBlockProps {
  columns: MultiRunColumn[];
  clusters: MultiRunCluster[];
}

export function DisagreeBlock({ columns, clusters }: DisagreeBlockProps) {
  const t = useTranslations("runs.conflicts");
  const headingId = React.useId();
  const [onlyConflicts, setOnlyConflicts] = React.useState(false);
  const rows = visibleRows(clusters, onlyConflicts);
  const emptyText = onlyConflicts ? t("noDisagreements") : t("noFindings");

  return (
    <section aria-labelledby={headingId} className={styles.block}>
      <div className={styles.header}>
        <h2 id={headingId} className={styles.title}>
          {t("title")}
        </h2>
        <label className={styles.switch}>
          <input
            type="checkbox"
            role="switch"
            checked={onlyConflicts}
            onChange={(event) => setOnlyConflicts(event.target.checked)}
          />
          <span>{t("onlyConflicts")}</span>
        </label>
      </div>
      {rows.length === 0 ? (
        <p className={styles.empty}>{emptyText}</p>
      ) : (
        <DisagreeTable labelledBy={headingId} columns={columns} rows={rows} />
      )}
    </section>
  );
}
