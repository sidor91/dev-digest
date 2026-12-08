"use client";

import { useTranslations } from "next-intl";
import { Button } from "@devdigest/ui";
import type { AttachmentsDraft } from "./useAttachmentsDraft";
import styles from "./ContextAttachmentsPanel.module.css";

/** Save, Discard and the draft's status; Discard shows only while the draft differs. */
export function SaveBar({ draft }: { draft: AttachmentsDraft }) {
  const t = useTranslations("context.attachments");
  return (
    <>
      {draft.error && (
        <p className={styles.error} role="alert">
          {draft.error}
        </p>
      )}
      <div className={styles.actions}>
        {draft.changed && <p className={styles.hint}>{t("unsaved")}</p>}
        {draft.saved && (
          <p className={styles.hint} role="status">
            {t("saved")}
          </p>
        )}
        {draft.changed && (
          <Button type="button" disabled={draft.saving} onClick={draft.discard}>
            {t("discard")}
          </Button>
        )}
        <Button
          type="button"
          kind="primary"
          disabled={!draft.changed}
          loading={draft.saving}
          onClick={draft.submit}
        >
          {t("save")}
        </Button>
      </div>
    </>
  );
}
