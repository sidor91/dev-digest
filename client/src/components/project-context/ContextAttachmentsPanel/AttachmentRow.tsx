"use client";

import { useTranslations } from "next-intl";
import { Icon } from "@devdigest/ui";
import { DocumentRow, type DocumentRowDocument } from "../DocumentRow";
import styles from "./ContextAttachmentsPanel.module.css";

const dragType = "application/x-devdigest-context-document";

/** Edits a row can make to the draft; all of them are blocked while saving. */
export interface AttachmentRowActions {
  disabled: boolean;
  attach: (path: string) => void;
  /** Removes the attachment at this index of the full list. */
  detach: (index: number) => void;
  /** Moves the attached row at `position` to `target`, both among the repository's attached rows. */
  move: (position: number, target: number) => void;
  /** Moves the attachment with this path to an index of the full list (drag and drop). */
  moveTo: (path: string, index: number) => void;
  preview: (path: string) => void;
}

interface AttachedState {
  index: number;
  position: number;
  last: boolean;
  missing: boolean;
  /** Labels the row "direct", on the agent tab where inherited rows also show. */
  direct?: boolean;
}

interface InheritedState {
  skillName: string;
  missing: boolean;
}

export function AttachmentRow({
  document,
  attached,
  inherited,
  actions,
}: {
  document: DocumentRowDocument;
  /** Set for an attached row; absent for a document that is not attached. */
  attached?: AttachedState;
  /**
   * Set for a read-only row the agent gets through a skill. It cannot be moved
   * or detached here; checking it attaches the document directly.
   */
  inherited?: InheritedState;
  actions: AttachmentRowActions;
}) {
  const t = useTranslations("context.attachments");
  const { path } = document;
  const draggable = !!attached && !actions.disabled;
  const missing = attached?.missing ?? inherited?.missing ?? false;

  return (
    <DocumentRow
      document={document}
      muted={missing}
      onDragOver={(event) => {
        if (attached && !actions.disabled && event.dataTransfer.types.includes(dragType)) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
        }
      }}
      onDrop={(event) => {
        if (!attached || actions.disabled) return;
        const from = event.dataTransfer.getData(dragType);
        if (!from) return;
        event.preventDefault();
        actions.moveTo(from, attached.index);
      }}
      leading={
        <>
          <span
            className={styles.dragHandle}
            data-draggable={draggable}
            draggable={draggable}
            aria-hidden="true"
            onDragStart={(event) => {
              event.dataTransfer.setData(dragType, path);
              event.dataTransfer.effectAllowed = "move";
            }}
          >
            <Icon.Menu size={15} />
          </span>
          <input
            type="checkbox"
            className={styles.checkbox}
            checked={!!attached}
            disabled={actions.disabled || (!!inherited && inherited.missing)}
            aria-label={t("attach", { path })}
            onChange={(event) => {
              if (event.currentTarget.checked) actions.attach(path);
              else if (attached) actions.detach(attached.index);
            }}
          />
        </>
      }
      trailing={
        <>
          {attached?.direct && <span className={styles.source}>{t("direct")}</span>}
          {inherited && (
            <span className={styles.source}>{t("fromSkill", { name: inherited.skillName })}</span>
          )}
          {missing ? (
            <span className={styles.missing} title={t("missingHint")}>
              {t("missing")}
            </span>
          ) : (
            <button
              type="button"
              className={styles.previewButton}
              aria-label={t("previewLabel", { path })}
              onClick={() => actions.preview(path)}
            >
              {t("preview")}
            </button>
          )}
          {attached && <RowActions path={path} attached={attached} actions={actions} />}
        </>
      }
    />
  );
}

/** Keyboard reordering: a disclosure with Move up and Move down, as in the agent Skills tab. */
function RowActions({
  path,
  attached,
  actions,
}: {
  path: string;
  attached: AttachedState;
  actions: AttachmentRowActions;
}) {
  const t = useTranslations("context.attachments");
  return (
    <details
      className={styles.rowActions}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && event.currentTarget.open) {
          event.currentTarget.open = false;
          event.currentTarget.querySelector("summary")?.focus();
        }
      }}
    >
      <summary aria-label={t("rowActions", { path })}>
        <span aria-hidden="true">⋯</span>
      </summary>
      <div
        className={styles.actionPanel}
        onClick={(event) => {
          const details = event.currentTarget.closest("details");
          if (details?.open) details.querySelector("summary")?.focus();
          if (details) details.open = false;
        }}
      >
        <button
          type="button"
          disabled={actions.disabled || attached.position === 0}
          onClick={() => actions.move(attached.position, attached.position - 1)}
        >
          {t("moveUp", { path })}
        </button>
        <button
          type="button"
          disabled={actions.disabled || attached.last}
          onClick={() => actions.move(attached.position, attached.position + 1)}
        >
          {t("moveDown", { path })}
        </button>
      </div>
    </details>
  );
}
