/* What the wizard shows while the files are generated, or why they could not be (Preview and
   Configure steps). */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Button } from "@devdigest/ui";
import { s } from "./styles";

interface GenerationStatusProps {
  generating: boolean;
  error: Error | null;
  onRetry: () => void;
}

export function GenerationStatus({ generating, error, onRetry }: GenerationStatusProps) {
  const t = useTranslations("ci.exportWizard");
  if (generating) return <p style={s.generating}>{t("generating")}</p>;
  if (!error) return null;
  return (
    <div role="alert" style={s.generationError}>
      <span style={s.generationErrorText}>{error.message}</span>
      <Button kind="secondary" size="sm" onClick={onRetry}>
        {t("tryAgain")}
      </Button>
    </div>
  );
}
