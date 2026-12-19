/* The two ways to install: open a PR (default) or download a zip (AC-26). Without a GitHub token
   the PR option is disabled and links to the API key settings (AC-32). */
"use client";

import React from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Badge, Icon } from "@devdigest/ui";
import { API_KEYS_HREF } from "./constants";
import type { InstallMethod } from "./helpers";
import { s } from "./styles";

const GROUP_NAME = "export-wizard-install-method";

interface InstallOptionsProps {
  method: InstallMethod;
  repoName: string;
  fileCount: number;
  /** No GitHub token is configured, so a PR cannot be opened. */
  tokenMissing: boolean;
  /** An install runs or is done: the choice is fixed. */
  locked: boolean;
  onChange: (method: InstallMethod) => void;
}

export function InstallOptions({
  method,
  repoName,
  fileCount,
  tokenMissing,
  locked,
  onChange,
}: InstallOptionsProps) {
  const t = useTranslations("ci.exportWizard");
  const prDisabled = tokenMissing || locked;
  return (
    <div role="radiogroup" aria-label={t("installOptionsLabel")} style={s.installOptions}>
      <label style={s.optionCard(method === "open_pr", prDisabled)}>
        <span style={s.optionHead}>
          <input
            type="radio"
            name={GROUP_NAME}
            checked={method === "open_pr"}
            disabled={prDisabled}
            onChange={() => onChange("open_pr")}
          />
          <Icon.GitPullRequest size={16} />
          <span style={s.optionTitle}>{t("installCardTitle")}</span>
          <Badge color="var(--accent-text)" bg="var(--accent-bg)" style={s.optionBadge}>
            {t("recommended")}
          </Badge>
        </span>
        <p style={s.optionBody}>{t("installCardBody", { repo: repoName, count: fileCount })}</p>
      </label>
      {tokenMissing && (
        <p style={s.hint}>
          {t("noTokenNote")}{" "}
          <Link href={API_KEYS_HREF} style={s.addRepoLink}>
            {t("noTokenLink")}
          </Link>
        </p>
      )}
      <label style={s.optionCard(method === "files", locked)}>
        <span style={s.optionHead}>
          <input
            type="radio"
            name={GROUP_NAME}
            checked={method === "files"}
            disabled={locked}
            onChange={() => onChange("files")}
          />
          <Icon.Copy size={16} />
          <span style={s.optionTitle}>{t("installZipTitle")}</span>
          <span style={s.optionHint}>{t("installZipHint")}</span>
        </span>
      </label>
    </div>
  );
}
