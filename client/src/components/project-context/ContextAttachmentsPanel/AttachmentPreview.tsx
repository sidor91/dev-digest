"use client";

import { useTranslations } from "next-intl";
import { Button, Markdown, Skeleton } from "@devdigest/ui";
import type { ProjectContextDocument } from "@devdigest/shared";
import { useProjectContextDocument } from "@/lib/hooks/project-context";
import { DocumentTokens, DocumentTypeBadge } from "../DocumentRow";
import styles from "./ContextAttachmentsPanel.module.css";

/** Read-only preview of one document; repository text goes through the safe `Markdown` renderer. */
export function AttachmentPreview({
  repoId,
  document,
  onClose,
}: {
  repoId: string;
  document: ProjectContextDocument;
  onClose: () => void;
}) {
  const t = useTranslations("context.preview");
  const tAttachments = useTranslations("context.attachments");
  const file = useProjectContextDocument(repoId, document.path);

  return (
    <section className={styles.preview} aria-label={t("label")}>
      <header className={styles.previewHeader}>
        <span className="mono">{document.path}</span>
        <DocumentTypeBadge type={document.type} />
        <DocumentTokens tokens={file.data?.tokens ?? document.tokens} />
        <Button type="button" size="sm" onClick={onClose}>
          {tAttachments("closePreview")}
        </Button>
      </header>
      {file.isPending && <Skeleton height={120} />}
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
          <p className={styles.hint}>{t("unavailable")}</p>
        ) : (
          <div className={styles.markdown}>
            <Markdown>{file.data.content}</Markdown>
          </div>
        ))}
    </section>
  );
}
