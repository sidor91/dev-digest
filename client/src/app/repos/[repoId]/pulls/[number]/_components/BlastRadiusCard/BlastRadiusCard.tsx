"use client";

import { useId, useState } from "react";
import { useTranslations } from "next-intl";
import { Icon } from "@devdigest/ui";
import type { DownstreamImpact } from "@devdigest/shared";
import { usePullBlast } from "@/lib/hooks/blast";
import { blastCounts, type BlastCounts } from "./blastCounts";
import styles from "./BlastRadiusCard.module.css";

export interface BlastRadiusCardProps {
  prId: string | null;
  /** Used by the resync action (ticket 04). */
  repoId: string;
  headSha: string;
  repoFullName: string | null;
}

const STAT_ORDER = ["symbols", "callers", "endpoints", "crons"] as const satisfies readonly (keyof BlastCounts)[];

function BlastStats({ counts }: { counts: BlastCounts }) {
  const t = useTranslations("blast");
  return (
    <ul className={styles.stats} aria-label={t("stat.label")}>
      {STAT_ORDER.map((key) => (
        <li key={key} className={styles.stat}>
          <strong className={styles.statCount}>{counts[key]}</strong> <span>{t(`stat.${key}`)}</span>
        </li>
      ))}
    </ul>
  );
}

function BlastRow({ impact }: { impact: DownstreamImpact }) {
  const t = useTranslations("blast");
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  return (
    <li className={styles.row}>
      <button
        type="button"
        className={styles.rowToggle}
        aria-expanded={open}
        aria-controls={open ? bodyId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <Icon.ChevronRight size={13} className={open ? `${styles.chevron} ${styles.chevronOpen}` : styles.chevron} aria-hidden="true" />
        <code className={styles.rowSymbol}>{impact.symbol}()</code>
        <span className={styles.rowCount}>{t("callerCount", { count: impact.callers.length })}</span>
      </button>
      {open && <div id={bodyId} className={styles.rowBody} />}
    </li>
  );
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
      ) : (
        <>
          <BlastStats counts={blastCounts(blast.data)} />
          <ul className={styles.rows}>
            {blast.data.downstream.map((impact, index) => (
              <BlastRow key={`${impact.symbol}-${index}`} impact={impact} />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
