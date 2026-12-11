"use client";

import { useFormatter, useNow, useTranslations } from "next-intl";
import { Button } from "@devdigest/ui";
import type { OnboardingTour } from "@devdigest/shared";
import { ShareLink } from "./ShareLink";
import { formatCost } from "./helpers";
import styles from "./OnboardingTourPage.module.css";

interface TourHeaderProps {
  title: string;
  tour: OnboardingTour | null;
  outOfDate: boolean;
  /** False while generation is unavailable or already running. */
  canGenerate: boolean;
  generating: boolean;
  onGenerate: () => void;
}

/** Title, the facts stored with the tour (subtitle, tokens, cost), and the page actions. */
export function TourHeader({
  title,
  tour,
  outOfDate,
  canGenerate,
  generating,
  onGenerate,
}: TourHeaderProps) {
  const t = useTranslations("onboarding.header");
  const format = useFormatter();
  // Without an explicit `now` the formatter reports ENVIRONMENT_FALLBACK and never advances; tick each minute.
  const now = useNow({ updateInterval: 60_000 });

  return (
    <header className={styles.header}>
      <div className={styles.headerText}>
        <h1>{title}</h1>
        {tour && (
          <>
            <p className={styles.subtitle}>
              {t("subtitle", {
                files: tour.files_indexed,
                time: format.relativeTime(new Date(tour.generated_at), now),
              })}
            </p>
            <p className={styles.subtitle}>
              {tour.cost_usd === null
                ? t("tokens", { tokensIn: tour.tokens_in, tokensOut: tour.tokens_out })
                : t("tokensWithCost", {
                    tokensIn: tour.tokens_in,
                    tokensOut: tour.tokens_out,
                    cost: formatCost(tour.cost_usd),
                  })}
            </p>
          </>
        )}
      </div>
      <div className={styles.actions}>
        {tour && outOfDate && <span className={styles.outOfDate}>{t("outOfDate")}</span>}
        <Button
          type="button"
          icon="RefreshCw"
          disabled={!canGenerate}
          loading={generating}
          onClick={onGenerate}
        >
          {tour ? t("regenerate") : t("generate")}
        </Button>
        <ShareLink />
      </div>
    </header>
  );
}
