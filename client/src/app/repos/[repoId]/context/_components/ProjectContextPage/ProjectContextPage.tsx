"use client";

import { useId, useState } from "react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { Button, EmptyState } from "@devdigest/ui";
import type { ProjectContextList } from "@devdigest/shared";
import { DocumentRow } from "@/components/project-context";
import { useProjectContext, useRefreshProjectContext } from "@/lib/hooks/project-context";
import { DocumentPreview } from "./DocumentPreview";
import styles from "./ProjectContextPage.module.css";

type ReadyList = Extract<ProjectContextList, { status: "ready" }>;

/**
 * View-only list of a repository's project documents with a preview. The only
 * action is Refresh, which rescans the local copy on the server.
 */
export function ProjectContextPage({ repoId }: { repoId: string }) {
  const t = useTranslations("context.page");
  const patternLabelId = useId();
  const list = useProjectContext(repoId);
  const refresh = useRefreshProjectContext(repoId);
  const data = list.data;

  return (
    <section className={styles.page} aria-label={t("title")}>
      <header className={styles.header}>
        <div className={styles.heading}>
          <h1>{t("title")}</h1>
          {data && (
            <p className={styles.pattern}>
              <span id={patternLabelId}>{t("patternLabel")}</span>
              <code className="mono" aria-labelledby={patternLabelId}>
                {data.pattern}
              </code>
            </p>
          )}
        </div>
        {data && (
          <Button
            type="button"
            size="sm"
            icon="RefreshCw"
            onClick={() => refresh.mutate()}
            loading={refresh.isPending}
          >
            {refresh.isPending ? t("refreshing") : t("refresh")}
          </Button>
        )}
      </header>
      {refresh.isError && (
        <div className={styles.error} role="alert">
          {t("refreshError")}{" "}
          <Button type="button" size="sm" onClick={() => refresh.mutate()}>
            {t("retry")}
          </Button>
        </div>
      )}
      {!data && list.isPending && (
        <p className={styles.muted} role="status">
          {t("loading")}
        </p>
      )}
      {!data && list.isError && (
        <div className={styles.error} role="alert">
          {t("loadError")}{" "}
          <Button type="button" size="sm" onClick={() => list.refetch()}>
            {t("retry")}
          </Button>
        </div>
      )}
      {data?.status === "not_cloned" && (
        <EmptyState icon="GitBranch" title={t("notCloned.title")} body={t("notCloned.body")} />
      )}
      {data?.status === "ready" && <ReadyContent repoId={repoId} list={data} />}
    </section>
  );
}

function ReadyContent({ repoId, list }: { repoId: string; list: ReadyList }) {
  const t = useTranslations("context.page");
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  // A rescan can drop the selected document; then nothing is selected.
  const selected = list.documents.find(({ path }) => path === selectedPath) ?? null;

  return (
    <>
      {list.documents.length === 0 ? (
        <EmptyState
          icon="FileText"
          title={t("empty.title")}
          body={t("empty.body", { pattern: list.pattern })}
        />
      ) : (
        <div className={styles.columns}>
          <ul className={styles.list} aria-label={t("listLabel")}>
            {list.documents.map((document) => (
              <DocumentRow
                key={document.path}
                document={document}
                selected={document.path === selected?.path}
                onSelect={setSelectedPath}
              />
            ))}
          </ul>
          <DocumentPreview repoId={repoId} document={selected} />
        </div>
      )}
      <ScanSummary list={list} />
    </>
  );
}

/** A scan newer than `now` (clock skew, or `now` from before a refresh) reads as "now", never "in N seconds". */
function scannedBefore(scannedAt: string, now: Date): Date {
  return new Date(Math.min(Date.parse(scannedAt), now.getTime()));
}

function ScanSummary({ list }: { list: ReadyList }) {
  const t = useTranslations("context.page");
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  return (
    <footer className={styles.footer}>
      <p>
        {t("footer", {
          files: list.files,
          tokens: list.tokens_total,
          time: format.relativeTime(scannedBefore(list.scanned_at, now), now),
        })}
      </p>
    </footer>
  );
}
