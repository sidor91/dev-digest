"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Button, Skeleton } from "@devdigest/ui";
import { useProjectContext } from "@/lib/hooks/project-context";
import { useActiveRepo } from "@/lib/repo-context";
import { AttachmentList, type AttachmentListProps } from "./AttachmentList";
import { countInOtherRepos } from "./helpers";
import { SaveBar } from "./SaveBar";
import type { AttachmentsDraft } from "./useAttachmentsDraft";
import styles from "./ContextAttachmentsPanel.module.css";

export interface ContextAttachmentsPanelProps {
  /** Staged attachments of the agent or skill, from `useAttachmentsDraft`. */
  draft: AttachmentsDraft;
  /**
   * Agent tab: documents inherited from enabled skills, every repository. They
   * show as read-only rows and count toward the total, each document once.
   */
  inherited?: AttachmentListProps["inherited"];
  /** Agent tab: labels the directly attached rows "direct". */
  markDirect?: boolean;
  /** Shown under the token total. */
  footer?: ReactNode;
}

/**
 * Attachment editor shared by the agent and skill Context tabs. It lists the
 * active repository's documents, edits only that repository's entries of the
 * draft, and keeps the entries of other repositories in place. The owning tab
 * holds the draft, so it survives a repository change and is dropped when the
 * tab unmounts.
 */
export function ContextAttachmentsPanel({ draft, ...listProps }: ContextAttachmentsPanelProps) {
  const t = useTranslations("context.attachments");
  const { repoId, repos, reposLoaded } = useActiveRepo();
  const otherRepos = repoId
    ? countInOtherRepos(draft.attachments, repoId, new Set(repos.map(({ id }) => id)))
    : 0;

  return (
    <div className={styles.panel}>
      {otherRepos > 0 && <p className={styles.note}>{t("otherRepos", { count: otherRepos })}</p>}
      {repoId ? (
        <RepositoryDocuments repoId={repoId} draft={draft} {...listProps} />
      ) : (
        reposLoaded && <p className={styles.hint}>{t("noRepo")}</p>
      )}
      <SaveBar draft={draft} />
    </div>
  );
}

function RepositoryDocuments({ repoId, ...props }: Omit<AttachmentListProps, "list">) {
  const t = useTranslations("context.attachments");
  const list = useProjectContext(repoId);

  if (list.isPending) {
    return (
      <div role="status" aria-label={t("loading")}>
        <Skeleton height={120} />
      </div>
    );
  }
  if (list.isError) {
    return (
      <div className={styles.error} role="alert">
        {t("loadError")}{" "}
        <Button type="button" size="sm" onClick={() => list.refetch()}>
          {t("retry")}
        </Button>
      </div>
    );
  }
  if (list.data.status === "not_cloned") return <p className={styles.hint}>{t("notCloned")}</p>;
  return <AttachmentList key={repoId} repoId={repoId} list={list.data} {...props} />;
}
