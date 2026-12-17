/* Why the install did not happen, and what to do next (AC-27, AC-31, AC-32, AC-34). The user's
   workflow text is not touched here: it stays with the wizard. */
"use client";

import React from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Button } from "@devdigest/ui";
import { API_KEYS_HREF } from "./constants";
import type { ShownFailure } from "./helpers";
import { s } from "./styles";

interface InstallFailureNoticeProps {
  failure: ShownFailure;
  onUseZip: () => void;
}

function UseZipButton({ onUseZip }: { onUseZip: () => void }) {
  const t = useTranslations("ci.exportWizard");
  return (
    <div style={s.failureActions}>
      <Button kind="secondary" size="sm" onClick={onUseZip}>
        {t("switchToZip")}
      </Button>
    </div>
  );
}

export function InstallFailureNotice({ failure, onUseZip }: InstallFailureNoticeProps) {
  const t = useTranslations("ci.exportWizard");
  return (
    <div role="alert" style={{ ...s.failure, ...s.installSection }}>
      {failure.kind === "workflow_rules" && (
        <>
          <div style={s.failureTitle}>{t("rulesTitle")}</div>
          <ul style={s.violations}>
            {failure.violations.map((violation) => (
              <li key={violation.rule}>{violation.message}</li>
            ))}
          </ul>
          <div>{t("rulesHint")}</div>
        </>
      )}
      {failure.kind === "scope_required" && (
        <>
          <div>{t("scopeRequired")}</div>
          <UseZipButton onUseZip={onUseZip} />
        </>
      )}
      {failure.kind === "token_missing" && (
        <>
          <div>
            {t("noTokenNote")}{" "}
            <Link href={API_KEYS_HREF} style={s.addRepoLink}>
              {t("noTokenLink")}
            </Link>
          </div>
          <UseZipButton onUseZip={onUseZip} />
        </>
      )}
      {failure.kind === "other" && <div>{failure.message}</div>}
    </div>
  );
}
