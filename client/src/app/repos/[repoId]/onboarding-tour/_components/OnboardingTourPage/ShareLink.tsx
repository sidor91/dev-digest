"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@devdigest/ui";
import styles from "./OnboardingTourPage.module.css";

type ShareState = "idle" | "copied" | "manual";

/** Copies the page URL. When the clipboard cannot be written, shows the URL in a field to copy by hand. */
export function ShareLink() {
  const t = useTranslations("onboarding.header");
  const [state, setState] = useState<ShareState>("idle");

  const share = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setState("copied");
    } catch {
      // No clipboard API (insecure context) or a refused write: both end in the manual field.
      setState("manual");
    }
  };

  return (
    <>
      <Button type="button" icon="Link" onClick={share}>
        {t("share")}
      </Button>
      {state === "copied" && (
        <span className={styles.copied} role="status">
          {t("linkCopied")}
        </span>
      )}
      {state === "manual" && (
        <input
          type="text"
          readOnly
          className={styles.linkField}
          aria-label={t("linkField")}
          value={window.location.href}
          onFocus={(event) => event.currentTarget.select()}
        />
      )}
    </>
  );
}
