/* ReviewFocusList — "Review focus — read these first" in the PR Brief block
   (SPEC-2026-12-08-pr-brief, AC-42, AC-43, AC-46, AC-48). Items keep their stored order and read
   `file:line — reason`; selecting one opens Files changed at that file and line. Every
   model-written text renders as React text: never Markdown or HTML. */
"use client";

import { useId } from "react";
import { useTranslations } from "next-intl";
import { Icon, Skeleton } from "@devdigest/ui";
import type { ReviewFocusItem } from "@devdigest/shared/contracts/brief";
import { shortenMiddle } from "../briefText";
import styles from "./ReviewFocusList.module.css";

export interface ReviewFocusListProps {
  items?: readonly ReviewFocusItem[];
  /** Opens Files changed at the file and line. Without it the items are plain text. */
  onOpenFile?: (path: string, line: number) => void;
  /** A generation runs: show a skeleton in place of the items (AC-3). */
  loading?: boolean;
}

export function ReviewFocusList({ items = [], onOpenFile, loading = false }: ReviewFocusListProps) {
  const t = useTranslations("brief");
  const headingId = useId();
  const title = t("focus.title");
  return (
    <div className={styles.root}>
      <h3 id={headingId} className={styles.heading}>
        <Icon.ListChecks size={14} aria-hidden="true" />
        {title}
        {!loading && (
          <span className={styles.count}>{t("focus.count", { count: items.length })}</span>
        )}
      </h3>
      {loading ? (
        <div className={styles.skeleton} role="group" aria-label={title} aria-busy="true">
          <Skeleton height={14} width="70%" />
          <Skeleton height={14} width="65%" />
          <Skeleton height={14} width="50%" />
        </div>
      ) : items.length === 0 ? (
        <p className={styles.empty}>{t("focus.empty")}</p>
      ) : (
        <ul className={styles.list} role="list" aria-label={title}>
          {items.map((item, index) => {
            const text = t("focus.item", {
              file: shortenMiddle(item.file),
              line: item.line,
              reason: item.reason,
            });
            const where = `${item.file}:${item.line}`;
            return (
              <li key={`${index}-${where}`}>
                {onOpenFile ? (
                  <button
                    type="button"
                    className={styles.item}
                    title={where}
                    onClick={() => onOpenFile(item.file, item.line)}
                  >
                    {text}
                  </button>
                ) : (
                  <span className={styles.item} title={where}>
                    {text}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
