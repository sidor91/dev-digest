"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Button } from "@devdigest/ui";
import type { CaseIssue } from "./helpers";
import { s } from "./styles";

/** Case-level server reasons (AC-11, AC-12) and the Cancel, Run case and Save actions. */
export function EditorFooter({
  reasons,
  canRun,
  canSave,
  running,
  saving,
  onCancel,
  onRun,
  onSave,
}: {
  reasons: readonly CaseIssue[];
  canRun: boolean;
  canSave: boolean;
  running: boolean;
  saving: boolean;
  onCancel: () => void;
  onRun: () => void;
  onSave: () => void;
}) {
  const t = useTranslations("eval.caseEditor");
  const reasonText = (issue: CaseIssue) => {
    const key = `reasons.${issue.code}`;
    return t.has(key) ? t(key) : issue.message;
  };
  return (
    <footer style={s.footer}>
      <div style={s.footerReasons}>
        {reasons.map((issue, index) => (
          <p key={index} style={s.error}>
            {reasonText(issue)}
          </p>
        ))}
      </div>
      <Button kind="secondary" type="button" onClick={onCancel}>
        {t("cancel")}
      </Button>
      <Button kind="secondary" type="button" icon="Play" disabled={!canRun} onClick={onRun}>
        {running ? t("running") : t("runCase")}
      </Button>
      <Button kind="primary" type="button" icon="Check" disabled={!canSave} onClick={onSave}>
        {saving ? t("saving") : t("save")}
      </Button>
    </footer>
  );
}
