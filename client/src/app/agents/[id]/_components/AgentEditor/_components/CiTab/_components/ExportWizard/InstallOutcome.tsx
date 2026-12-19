/* What a finished install shows: the pull request link (AC-28) or the note that the zip was saved
   (AC-30). */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Icon } from "@devdigest/ui";
import type { InstallOutcome as Outcome } from "./useInstallAction";
import { s } from "./styles";

export function InstallOutcome({ outcome, repoName }: { outcome: Outcome; repoName: string }) {
  const t = useTranslations("ci.exportWizard");
  return (
    <div role="status" style={{ ...s.outcome, ...s.installSection }}>
      <Icon.Check size={15} />
      {outcome.method === "files" && <span>{t("zipSaved", { repo: repoName })}</span>}
      {outcome.method === "open_pr" && <span>{t("prOpened")}</span>}
      {outcome.method === "open_pr" && outcome.prUrl && (
        <a href={outcome.prUrl} target="_blank" rel="noopener noreferrer" style={s.outcomeLink}>
          {t("viewPr")}
        </a>
      )}
    </div>
  );
}
