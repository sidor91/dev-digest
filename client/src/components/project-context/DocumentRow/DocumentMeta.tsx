"use client";

import { useTranslations } from "next-intl";
import type { ProjectContextDocType } from "@devdigest/shared";
import styles from "./DocumentRow.module.css";

/** Type badge of a document; renders nothing for documents without a type. */
export function DocumentTypeBadge({ type }: { type: ProjectContextDocType | null }) {
  const t = useTranslations("context.document");
  if (!type) return null;
  return (
    <span className={styles.badge} data-doc-type={type}>
      {t(`type.${type}`)}
    </span>
  );
}

/** Token count of a document; null means the server could not count it. */
export function DocumentTokens({ tokens }: { tokens: number | null }) {
  const t = useTranslations("context.document");
  return (
    <span className={styles.tokens}>
      {tokens == null ? t("tokensUnknown") : t("tokens", { count: tokens })}
    </span>
  );
}
