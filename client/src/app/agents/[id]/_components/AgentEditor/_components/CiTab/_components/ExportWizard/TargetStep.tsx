/* Target step: the CI to export to and the repository to export into (AC-4, AC-5, AC-6). */
"use client";

import React from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import type { Repo } from "@devdigest/shared";
import { Badge, Icon } from "@devdigest/ui";
import { CI_TARGETS, SELECTED_TARGET } from "./constants";
import { s } from "./styles";

const REPO_SELECT_ID = "export-wizard-repo";

interface TargetStepProps {
  /** The repositories added to DevDigest: the only choices (AC-5). */
  repos: readonly Repo[];
  /** The repository list has loaded, so an empty list means none was added. */
  reposLoaded: boolean;
  repoId: string | null;
  onRepoChange: (repoId: string) => void;
}

export function TargetStep({ repos, reposLoaded, repoId, onRepoChange }: TargetStepProps) {
  const t = useTranslations("ci.exportWizard");
  return (
    <>
      <div style={s.targetGrid}>
        {CI_TARGETS.map(({ key, icon, available }) => {
          const selected = available && key === SELECTED_TARGET;
          const TargetIcon = Icon[icon];
          return (
            <button
              key={key}
              type="button"
              disabled={!available}
              aria-pressed={selected}
              style={s.targetCard(selected, available)}
            >
              <div style={s.targetHead}>
                <div style={s.targetIcon(selected)}>
                  <TargetIcon size={18} />
                </div>
                <span style={s.targetName}>{t(`targets.${key}`)}</span>
                {available && (
                  <Badge color="var(--accent-text)" bg="var(--accent-bg)" style={s.targetBadge}>
                    {t("recommended")}
                  </Badge>
                )}
                {!available && <span style={s.targetBadge}>{t("comingSoon")}</span>}
              </div>
              <p style={s.targetDesc}>{t(`targets.${key}Desc`)}</p>
            </button>
          );
        })}
      </div>
      {reposLoaded && repos.length === 0 && (
        <div style={s.repoField}>
          <Link href="/onboarding" style={s.addRepoLink}>
            {t("noRepos")}
          </Link>
        </div>
      )}
      {repos.length > 0 && (
        <div style={s.repoField}>
          <label htmlFor={REPO_SELECT_ID} style={s.repoLabel}>
            {t("repoLabel")}
          </label>
          <select
            id={REPO_SELECT_ID}
            className="mono"
            value={repoId ?? ""}
            onChange={(e) => onRepoChange(e.target.value)}
            style={s.repoSelect}
          >
            {repos.map((repo) => (
              <option key={repo.id} value={repo.id}>
                {repo.full_name}
              </option>
            ))}
          </select>
        </div>
      )}
    </>
  );
}
