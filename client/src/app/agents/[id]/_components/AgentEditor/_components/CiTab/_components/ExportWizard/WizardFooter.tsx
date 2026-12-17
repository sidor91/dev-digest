/* Footer of the Export wizard: Back from the second step on, Continue until the Install step,
   which has its own action. */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Button } from "@devdigest/ui";
import { s } from "./styles";

interface WizardFooterProps {
  showBack: boolean;
  /** Install, the last step, has its own action instead of Continue. */
  showContinue: boolean;
  continueEnabled: boolean;
  onBack: () => void;
  onContinue: () => void;
}

export function WizardFooter({
  showBack,
  showContinue,
  continueEnabled,
  onBack,
  onContinue,
}: WizardFooterProps) {
  const t = useTranslations("ci.exportWizard");
  return (
    <div style={s.footer}>
      {showBack && (
        <Button kind="ghost" icon="ChevronLeft" onClick={onBack}>
          {t("back")}
        </Button>
      )}
      {showContinue && (
        <div style={s.footerEnd}>
          <Button
            kind="primary"
            iconRight="ArrowRight"
            disabled={!continueEnabled}
            onClick={onContinue}
          >
            {t("continue")}
          </Button>
        </div>
      )}
    </div>
  );
}
