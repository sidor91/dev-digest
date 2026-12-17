/* Asks before a changed choice regenerates the workflow over the user's edits (AC-20). */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Button } from "@devdigest/ui";
import { s } from "./styles";

interface DiscardEditsNoticeProps {
  onDiscard: () => void;
  onKeep: () => void;
}

export function DiscardEditsNotice({ onDiscard, onKeep }: DiscardEditsNoticeProps) {
  const t = useTranslations("ci.exportWizard");
  return (
    <div role="group" aria-labelledby={TITLE_ID} style={s.discardNotice}>
      <div id={TITLE_ID} style={s.discardTitle}>
        {t("discardTitle")}
      </div>
      <p style={s.discardBody}>{t("discardBody")}</p>
      <div style={s.discardActions}>
        <Button kind="secondary" size="sm" onClick={onKeep}>
          {t("keepEdits")}
        </Button>
        <Button kind="primary" size="sm" onClick={onDiscard}>
          {t("discardEdits")}
        </Button>
      </div>
    </div>
  );
}

const TITLE_ID = "export-wizard-discard-title";
