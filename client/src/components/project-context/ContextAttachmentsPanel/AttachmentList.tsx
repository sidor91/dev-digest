"use client";

import { useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { TextInput } from "@devdigest/ui";
import type { InheritedContextAttachment, ProjectContextList } from "@devdigest/shared";
import { AttachmentPreview } from "./AttachmentPreview";
import { AttachmentRow, type AttachmentRowActions } from "./AttachmentRow";
import { attachedTokens, buildRows, moveAttachment } from "./helpers";
import type { AttachmentsDraft } from "./useAttachmentsDraft";
import styles from "./ContextAttachmentsPanel.module.css";

type ReadyList = Extract<ProjectContextList, { status: "ready" }>;

export interface AttachmentListProps {
  repoId: string;
  list: ReadyList;
  draft: AttachmentsDraft;
  /** Documents the agent gets through its enabled skills, every repository. */
  inherited?: readonly InheritedContextAttachment[];
  /** Labels attached rows "direct". */
  markDirect?: boolean;
  /** Shown under the token total. */
  footer?: ReactNode;
}

/**
 * The active repository's documents in run order: attached rows in stored
 * order, then inherited rows, then the rest.
 */
export function AttachmentList({
  repoId,
  list,
  draft,
  inherited,
  markDirect = false,
  footer,
}: AttachmentListProps) {
  const t = useTranslations("context.attachments");
  const [filter, setFilter] = useState("");
  const [previewPath, setPreviewPath] = useState<string | null>(null);
  const { attachments } = draft;
  const rows = buildRows(attachments, list.documents, repoId, inherited);
  const total = attachedTokens(rows);
  const attachedCount = rows.attached.filter(({ missing }) => !missing).length;
  const query = filter.trim().toLowerCase();
  const matches = (path: string) => path.toLowerCase().includes(query);
  const previewDocument = list.documents.find(({ path }) => path === previewPath) ?? null;

  const actions: AttachmentRowActions = {
    disabled: draft.saving,
    attach: (path) => draft.edit([...attachments, { repo_id: repoId, path }]),
    detach: (index) => draft.edit(attachments.filter((_, position) => position !== index)),
    move: (position, target) => {
      const from = rows.attached[position]?.index;
      const to = rows.attached[target]?.index;
      if (from !== undefined && to !== undefined) draft.edit(moveAttachment(attachments, from, to));
    },
    moveTo: (path, index) => {
      const from = rows.attached.find(({ document }) => document.path === path)?.index;
      if (from !== undefined) draft.edit(moveAttachment(attachments, from, index));
    },
    preview: setPreviewPath,
  };

  return (
    <>
      <p className={styles.hint}>{t("orderHint")}</p>
      <div className={styles.toolbar}>
        <TextInput
          type="search"
          placeholder={t("filterPlaceholder")}
          aria-label={t("filterPlaceholder")}
          value={filter}
          onChange={setFilter}
        />
        <p className={styles.count}>
          {t("attachedCount", { attached: attachedCount, total: list.documents.length })}
        </p>
      </div>
      {list.documents.length === 0 && rows.attached.length === 0 && rows.inherited.length === 0 ? (
        <p className={styles.hint}>{t("empty", { pattern: list.pattern })}</p>
      ) : (
        <ol className={styles.list} aria-label={t("listLabel")}>
          {rows.attached.map(
            (row, position) =>
              matches(row.document.path) && (
                <AttachmentRow
                  key={row.document.path}
                  document={row.document}
                  attached={{
                    index: row.index,
                    position,
                    last: position === rows.attached.length - 1,
                    missing: row.missing,
                    direct: markDirect,
                  }}
                  actions={actions}
                />
              ),
          )}
          {rows.inherited.map(
            (row) =>
              matches(row.document.path) && (
                <AttachmentRow
                  key={row.document.path}
                  document={row.document}
                  inherited={{ skillName: row.skillName, missing: row.missing }}
                  actions={actions}
                />
              ),
          )}
          {rows.unattached.map(
            (document) =>
              matches(document.path) && (
                <AttachmentRow key={document.path} document={document} actions={actions} />
              ),
          )}
        </ol>
      )}
      {query &&
        ![
          ...rows.attached,
          ...rows.inherited,
          ...rows.unattached.map((document) => ({ document })),
        ].some(({ document }) => matches(document.path)) && (
          <p className={styles.hint}>{t("noMatch")}</p>
        )}
      <p className={styles.total}>{t("total", { count: total })}</p>
      {footer && <p className={styles.footer}>{footer}</p>}
      {total > list.limit_tokens && (
        <p className={styles.warning} role="status">
          {t("overLimit", { total, limit: list.limit_tokens })}
        </p>
      )}
      {previewDocument && (
        <AttachmentPreview
          repoId={repoId}
          document={previewDocument}
          onClose={() => setPreviewPath(null)}
        />
      )}
    </>
  );
}
