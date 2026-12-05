"use client";

import { useTranslations } from "next-intl";
import { usePullBlast } from "@/lib/hooks/blast";
import styles from "./BlastRadiusCard.module.css";

export interface BlastRadiusCardProps {
  prId: string | null;
  /** Used by the resync action (ticket 04). */
  repoId: string;
  headSha: string;
  repoFullName: string | null;
}

export function BlastRadiusCard({ prId }: BlastRadiusCardProps) {
  const t = useTranslations("blast");
  const blast = usePullBlast(prId);
  return (
    <section className={styles.card} aria-label={t("title")}>
      <h2 className={styles.title}>{t("title")}</h2>
      {blast.isPending ? (
        <p role="status" className={styles.message}>{t("loading")}</p>
      ) : blast.isError ? (
        <p role="alert" className={styles.message}>{t("error")}</p>
      ) : null}
    </section>
  );
}
