"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Badge, Button, Icon } from "@devdigest/ui";
import type { CiInstallation } from "@devdigest/shared";
import { verdictColors } from "@/lib/ci-runs";
import { safeGithubUrl } from "@/lib/github-urls";
import { INELIGIBLE_REASON_ID } from "./constants";
import { RelativeTime } from "./RelativeTime";
import { s } from "./styles";

function LastRun({ lastRun }: { lastRun: CiInstallation["last_run"] }) {
  const t = useTranslations("ci");
  if (!lastRun) return <span style={s.muted}>{t("ciTab.noRuns")}</span>;
  const colors = verdictColors(lastRun.verdict);
  return (
    <>
      <Badge color={colors.color} bg={colors.bg} dot>
        {t(`runs.verdict.${lastRun.verdict}`)}
      </Badge>
      <span style={s.muted}>
        <RelativeTime iso={lastRun.ran_at} />
      </span>
    </>
  );
}

function InstallationRow({
  installation,
  canExport,
  onUpdate,
}: {
  installation: CiInstallation;
  /** The agent can be exported; otherwise "Update CI config" is disabled (AC-2). */
  canExport: boolean;
  onUpdate: (repoId: string) => void;
}) {
  const t = useTranslations("ci");
  const prUrl = safeGithubUrl(installation.pr_url);
  return (
    <li aria-label={installation.repo} style={s.row}>
      <span className="mono" style={s.repoName} title={installation.repo}>
        {installation.repo}
      </span>
      <Badge>{t(`exportWizard.targets.${installation.target_type}`)}</Badge>
      <Badge
        color={installation.state === "active" ? "var(--ok)" : "var(--text-secondary)"}
        bg={installation.state === "active" ? "var(--ok-bg)" : "var(--bg-hover)"}
      >
        {t(`ciTab.state.${installation.state}`)}
      </Badge>
      <LastRun lastRun={installation.last_run} />
      <span className="mono" style={s.muted}>
        {`v${installation.config_version}`}
      </span>
      {prUrl && (
        <a href={prUrl} target="_blank" rel="noopener noreferrer" style={s.link}>
          {t("ciTab.installPr")}
        </a>
      )}
      {installation.outdated && (
        <>
          <Badge color="var(--warn)" bg="var(--warn-bg)">
            {t("ciTab.outdated")}
          </Badge>
          <Button
            kind="secondary"
            size="sm"
            disabled={!canExport}
            aria-describedby={canExport ? undefined : INELIGIBLE_REASON_ID}
            onClick={() => onUpdate(installation.repo_id)}
          >
            {t("ciTab.updateConfig")}
          </Button>
        </>
      )}
    </li>
  );
}

/** The agent's installations, one row per repository (AC-53), and the row that adds another. An
    outdated installation offers "Update CI config" for its repository (AC-54). Names and states are
    plain text and links go to GitHub only (AC-59). */
export function InstallationsList({
  installations,
  canAdd,
  onAdd,
  onUpdate,
}: {
  installations: CiInstallation[];
  /** "Add repository" and "Update CI config" are offered only for an agent that can be exported
      (AC-2). */
  canAdd: boolean;
  onAdd: () => void;
  onUpdate: (repoId: string) => void;
}) {
  const t = useTranslations("ci.ciTab");
  return (
    <>
      <ul style={s.list}>
        {installations.map((installation) => (
          <InstallationRow
            key={installation.id}
            installation={installation}
            canExport={canAdd}
            onUpdate={onUpdate}
          />
        ))}
      </ul>
      <button
        type="button"
        style={s.addRepo}
        disabled={!canAdd}
        aria-describedby={canAdd ? undefined : INELIGIBLE_REASON_ID}
        onClick={onAdd}
      >
        <Icon.Plus size={14} />
        {t("addRepository")}
      </button>
    </>
  );
}
