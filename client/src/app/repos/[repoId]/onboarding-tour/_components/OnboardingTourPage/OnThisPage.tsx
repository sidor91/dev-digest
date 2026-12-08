"use client";

import { useState, type MouseEvent } from "react";
import { useTranslations } from "next-intl";
import { TOUR_SECTIONS, sectionDomId, type TourSectionKey } from "./helpers";
import styles from "./OnboardingTourPage.module.css";

/** Table of contents: selecting a section scrolls its card into view without touching the URL. */
export function OnThisPage() {
  const t = useTranslations("onboarding.sections");
  const [active, setActive] = useState<TourSectionKey>(TOUR_SECTIONS[0].key);

  const select = (event: MouseEvent<HTMLAnchorElement>, key: TourSectionKey) => {
    event.preventDefault();
    setActive(key);
    document
      .getElementById(sectionDomId(key))
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <nav className={styles.toc} aria-label={t("onThisPage")}>
      <p className={styles.tocLabel}>{t("onThisPage")}</p>
      <ul className={styles.tocList}>
        {TOUR_SECTIONS.map(({ key }) => (
          <li key={key}>
            <a
              href={`#${sectionDomId(key)}`}
              className={
                key === active ? `${styles.tocLink} ${styles.tocLinkActive}` : styles.tocLink
              }
              aria-current={key === active ? "location" : undefined}
              onClick={(event) => select(event, key)}
            >
              {t(key)}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
