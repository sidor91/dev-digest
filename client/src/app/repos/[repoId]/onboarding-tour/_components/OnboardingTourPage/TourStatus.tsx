"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { Button } from "@devdigest/ui";
import type { OnboardingTourState } from "@devdigest/shared";
import styles from "./OnboardingTourPage.module.css";

interface TourStatusProps {
  state: OnboardingTourState;
  /** Message of a refused or failed generate request, when there is one. */
  startError: string | null;
  canGenerate: boolean;
  onRetry: () => void;
}

/** What blocks or went wrong with generation, in words and with the next step. Always above the stored tour. */
export function TourStatus({ state, startError, canGenerate, onRetry }: TourStatusProps) {
  const t = useTranslations("onboarding.status");
  const { availability, generation } = state;
  const failed = generation.status === "failed" ? generation.error : null;

  return (
    <>
      {!availability.can_generate && availability.reason && (
        <div className={styles.notice}>
          <p className={styles.noticeTitle}>{t(`unavailable.${availability.reason}`)}</p>
          <p className={styles.noticeText}>{t(`nextStep.${availability.reason}`)}</p>
        </div>
      )}
      {generation.status === "running" && (
        <p className={styles.notice} role="status">
          {t("generating")}
        </p>
      )}
      {failed && (
        <div className={styles.notice} role="alert">
          <p className={styles.noticeTitle}>{t("failed", { message: failed.message })}</p>
          {failed.code === "missing_api_key" && (
            <p className={styles.noticeText}>
              {t("failedSettings")} <Link href="/settings/models">{t("settingsLink")}</Link>
            </p>
          )}
          <Button type="button" size="sm" disabled={!canGenerate} onClick={onRetry}>
            {t("retry")}
          </Button>
        </div>
      )}
      {startError && (
        <div className={styles.notice} role="alert">
          <p className={styles.noticeTitle}>{t("startFailed", { message: startError })}</p>
        </div>
      )}
    </>
  );
}
