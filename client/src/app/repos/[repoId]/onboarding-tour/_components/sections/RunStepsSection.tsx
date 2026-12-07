"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { IconBtn } from "@devdigest/ui";
import type { OnboardingTour } from "@devdigest/shared";
import styles from "./sections.module.css";

const COPIED_MS = 1500;

/** The kept run steps, numbered, with a warning above them and a copy button per command. */
export function RunStepsSection({ steps }: { steps: OnboardingTour["run_steps"] }) {
  const t = useTranslations("onboarding.cards");
  // Index of the row whose copy just succeeded; only one row shows the confirmation at a time.
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = async (command: string, index: number) => {
    try {
      // Only the command: the note and the folder are display text and stay out of the clipboard.
      await navigator.clipboard.writeText(command);
    } catch {
      // No clipboard API or a refused write: leave the button as it was.
      return;
    }
    setCopiedIndex(index);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopiedIndex(null), COPIED_MS);
  };

  if (steps.length === 0) return <p className={styles.empty}>{t("noRunSteps")}</p>;

  return (
    <div className={styles.runSteps}>
      <p className={styles.warning}>{t("runWarning")}</p>
      <ol className={styles.list}>
        {steps.map((step, index) => (
          <li key={`${step.folder}\u0000${step.command}\u0000${index}`} className={styles.step}>
            <span className={styles.stepNumber}>{index + 1}</span>
            <div className={styles.stepMain}>
              {step.folder !== "" && <span className={styles.folder}>{step.folder}</span>}
              <code className={styles.command}>{step.command}</code>
              {step.note && <span className={styles.note}>{step.note}</span>}
            </div>
            {copiedIndex === index && <span className={styles.copied} role="status">{t("copied")}</span>}
            <IconBtn icon="Copy" label={t("copyCommand")} size={28} onClick={() => copy(step.command, index)} />
          </li>
        ))}
      </ol>
    </div>
  );
}
