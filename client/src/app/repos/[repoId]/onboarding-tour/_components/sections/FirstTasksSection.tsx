"use client";

import { useTranslations } from "next-intl";
import type { OnboardingTour } from "@devdigest/shared";
import { githubBlobUrl } from "@/lib/github-urls";
import { truncateText } from "./helpers";
import styles from "./sections.module.css";

interface FirstTasksSectionProps {
  tasks: OnboardingTour["first_tasks"];
  repoFullName: string;
  /** The tour's commit: each link opens the file at the line where the marker was found. */
  commitSha: string;
}

/** TODO and FIXME lines found in the code. The text is repository content: shown as plain text only. */
export function FirstTasksSection({ tasks, repoFullName, commitSha }: FirstTasksSectionProps) {
  const t = useTranslations("onboarding.cards");

  if (tasks.length === 0) return <p className={styles.empty}>{t("noFirstTasks")}</p>;

  return (
    <ul className={styles.list}>
      {tasks.map((task) => (
        <li key={`${task.path}:${task.line}`} className={styles.task}>
          <span className={styles.marker}>{task.marker}</span>
          <div className={styles.rowMain}>
            <a
              className={styles.taskLink}
              href={githubBlobUrl(repoFullName, commitSha, task.path, task.line)}
              target="_blank"
              rel="noopener noreferrer"
            >
              {`${task.path}:${task.line}`}
            </a>
            <span className={styles.taskText}>{truncateText(task.text)}</span>
          </div>
        </li>
      ))}
    </ul>
  );
}
