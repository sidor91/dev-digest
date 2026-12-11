"use client";

import { useId, useState, type ReactNode } from "react";
import { Icon, type IconName } from "@devdigest/ui";
import styles from "./OnboardingTourPage.module.css";

interface SectionCardProps {
  /** DOM id of the card, the scroll target of the "On this page" list. */
  id: string;
  title: string;
  icon: IconName;
  children?: ReactNode;
}

/** A collapsible tour card: the header button toggles the body and starts expanded. */
export function SectionCard({ id, title, icon, children }: SectionCardProps) {
  const [expanded, setExpanded] = useState(true);
  const bodyId = useId();
  const I = Icon[icon];

  return (
    <section id={id} className={styles.card}>
      <h2 className={styles.cardHeading}>
        <button
          type="button"
          className={styles.cardToggle}
          aria-expanded={expanded}
          aria-controls={bodyId}
          onClick={() => setExpanded((open) => !open)}
        >
          <span className={styles.cardIcon} aria-hidden="true">
            <I size={16} />
          </span>
          <span className={styles.cardTitle}>{title}</span>
          <span
            className={expanded ? styles.chevron : `${styles.chevron} ${styles.chevronCollapsed}`}
            aria-hidden="true"
          >
            <Icon.ChevronDown size={16} />
          </span>
        </button>
      </h2>
      <div id={bodyId} className={styles.cardBody} hidden={!expanded}>
        {children}
      </div>
    </section>
  );
}
