/* Names the agent whose CI installation the install replaces, and asks for a confirmation before
   Install is enabled (AC-7). */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { s } from "./styles";

interface ReplaceNoticeProps {
  agentName: string;
  repoName: string;
  confirmed: boolean;
  onConfirmedChange: (confirmed: boolean) => void;
}

export function ReplaceNotice({
  agentName,
  repoName,
  confirmed,
  onConfirmedChange,
}: ReplaceNoticeProps) {
  const t = useTranslations("ci.exportWizard");
  const titleId = React.useId();
  return (
    <div role="group" aria-labelledby={titleId} style={{ ...s.discardNotice, ...s.installSection }}>
      <div id={titleId} style={s.discardTitle}>
        {t("replace.title", { agentName })}
      </div>
      <p style={s.discardBody}>{t("replace.body", { repo: repoName, agentName })}</p>
      <label style={s.confirmRow}>
        <input
          type="checkbox"
          checked={confirmed}
          onChange={(e) => onConfirmedChange(e.target.checked)}
        />
        {t("replace.confirm", { agentName, repo: repoName })}
      </label>
    </div>
  );
}
