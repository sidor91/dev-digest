"use client";

import type { DragEventHandler, ReactNode } from "react";
import { useTranslations } from "next-intl";
import type { ProjectContextDocument } from "@devdigest/shared";
import { truncateMiddle } from "../helpers";
import { DocumentTokens, DocumentTypeBadge } from "./DocumentMeta";
import styles from "./DocumentRow.module.css";

/** Longest folder text shown in a row; longer folders are shortened in the middle. */
export const FOLDER_MAX_CHARS = 48;

export type DocumentRowDocument = Pick<
  ProjectContextDocument,
  "path" | "name" | "folder" | "type" | "tokens"
>;

export interface DocumentRowProps {
  document: DocumentRowDocument;
  /** Makes the row body a button that selects the document. */
  onSelect?: (path: string) => void;
  selected?: boolean;
  /** Controls placed before the row body, such as a checkbox or drag handle. */
  leading?: ReactNode;
  /** Controls or labels placed after the row body, such as a Preview button. */
  trailing?: ReactNode;
  /** Dims the row, for example for an attached document the scan no longer lists. */
  muted?: boolean;
  /** Makes the whole row a drop target, for drag-and-drop reordering. */
  onDragOver?: DragEventHandler<HTMLLIElement>;
  onDrop?: DragEventHandler<HTMLLIElement>;
}

/**
 * One document as a list item: file name, folder, type badge and token count.
 * The item's accessible name and hover title are the full path. Render it
 * inside a `<ul>` or `<ol>`.
 */
export function DocumentRow({
  document,
  onSelect,
  selected = false,
  leading,
  trailing,
  muted = false,
  onDragOver,
  onDrop,
}: DocumentRowProps) {
  const t = useTranslations("context.document");
  const folder = document.folder
    ? truncateMiddle(document.folder, FOLDER_MAX_CHARS)
    : t("repositoryRoot");
  const body = (
    <>
      <span className={styles.names}>
        <span className={styles.name}>{document.name}</span>
        <span className={`mono ${styles.folder}`}>{folder}</span>
      </span>
      <DocumentTypeBadge type={document.type} />
      <DocumentTokens tokens={document.tokens} />
    </>
  );
  return (
    <li
      aria-label={document.path}
      title={document.path}
      className={styles.row}
      data-selected={selected || undefined}
      data-muted={muted || undefined}
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
      {leading}
      {onSelect ? (
        <button
          type="button"
          className={styles.body}
          aria-pressed={selected}
          onClick={() => onSelect(document.path)}
        >
          {body}
        </button>
      ) : (
        <div className={styles.body}>{body}</div>
      )}
      {trailing}
    </li>
  );
}
