"use client";

import { useTranslations } from "next-intl";
import { githubBlobUrl } from "@/lib/github-urls";
import { shortenPath } from "./helpers";
import styles from "./sections.module.css";

export interface FileRow {
  path: string;
  reason: string | null;
  /** Only the critical paths carry an import count. */
  importers?: number;
}

interface FileListSectionProps {
  /** `critical` shows importer counts; `reading` numbers the rows. */
  variant: "critical" | "reading";
  items: FileRow[];
  repoFullName: string;
  /** The tour's commit: the links open the files as they were when the tour was made. */
  commitSha: string;
}

/** Critical paths and the guided reading path: one row per file with its reason and an Open link. */
export function FileListSection({ variant, items, repoFullName, commitSha }: FileListSectionProps) {
  const t = useTranslations("onboarding.cards");

  if (items.length === 0) {
    return (
      <p className={styles.empty}>
        {variant === "critical" ? t("noCriticalPaths") : t("noReadingPath")}
      </p>
    );
  }

  return (
    <ol className={styles.list}>
      {items.map((item, index) => (
        <li key={item.path} className={styles.row}>
          {variant === "reading" && <span className={styles.number}>{index + 1}</span>}
          <div className={styles.rowMain}>
            <span className={styles.path} title={item.path}>
              {shortenPath(item.path)}
            </span>
            {item.importers !== undefined && (
              <span className={styles.meta}>{t("importedBy", { count: item.importers })}</span>
            )}
            {item.reason && <span className={styles.reason}>{item.reason}</span>}
          </div>
          <a
            className={styles.open}
            href={githubBlobUrl(repoFullName, commitSha, item.path)}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t("openFile", { path: item.path })}
          >
            {t("open")}
          </a>
        </li>
      ))}
    </ol>
  );
}
