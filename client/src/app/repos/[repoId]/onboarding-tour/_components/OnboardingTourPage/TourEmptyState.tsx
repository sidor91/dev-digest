"use client";

import { useTranslations } from "next-intl";
import styles from "./OnboardingTourPage.module.css";

/** Shown when nothing is stored and generation is possible. The Generate button is the header's. */
export function TourEmptyState() {
  const t = useTranslations("onboarding.empty");
  return (
    <div className={styles.empty}>
      <p className={styles.emptyTitle}>{t("title")}</p>
      <p className={styles.noticeText}>{t("body")}</p>
    </div>
  );
}
