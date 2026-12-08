"use client";

import { useTranslations } from "next-intl";
import { Button, Markdown, Skeleton } from "@devdigest/ui";
import type { ProjectContextDocument } from "@devdigest/shared";
import { DocumentTokens, DocumentTypeBadge } from "@/components/project-context";
import { useProjectContextDocument } from "@/lib/hooks/project-context";
import styles from "./ProjectContextPage.module.css";

/** Read-only preview of one document; untrusted text goes through the safe `Markdown` renderer. */
export function DocumentPreview({
  repoId,
  document,
}: {
  repoId: string;
  document: ProjectContextDocument | null;
}) {
  const t = useTranslations("context.preview");
  return (
    <section className={styles.preview} aria-label={t("label")}>
      {document ? (
        <DocumentPreviewBody repoId={repoId} document={document} />
      ) : (
        <p className={styles.muted}>{t("placeholder")}</p>
      )}
    </section>
  );
}

function DocumentPreviewBody({
  repoId,
  document,
}: {
  repoId: string;
  document: ProjectContextDocument;
}) {
  const t = useTranslations("context.preview");
  const file = useProjectContextDocument(repoId, document.path);
  const tokens = file.data?.tokens ?? document.tokens;

  return (
    <>
      <header className={styles.previewHeader}>
        <div className={styles.previewTitle}>
          <h2>{document.name}</h2>
          <span className="mono">{document.path}</span>
        </div>
        <div className={styles.previewMeta}>
          <DocumentTypeBadge type={document.type} />
          <DocumentTokens tokens={tokens} />
          <span>{t("usedBy", { count: document.used_by })}</span>
        </div>
      </header>
      {file.isPending && <Skeleton height={160} />}
      {file.isError && (
        <div className={styles.error} role="alert">
          {t("loadError")}{" "}
          <Button type="button" size="sm" onClick={() => file.refetch()}>
            {t("retry")}
          </Button>
        </div>
      )}
      {file.data &&
        (file.data.content == null ? (
          <p className={styles.muted}>{t("unavailable")}</p>
        ) : (
          <div className={styles.markdown}>
            <Markdown>{file.data.content}</Markdown>
          </div>
        ))}
    </>
  );
}
