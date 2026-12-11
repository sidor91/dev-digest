/* RiskAreasList — the PR Brief's Risk areas inside the Intent card (SPEC-2026-12-08-pr-brief,
   AC-36 to AC-41, AC-48). Each risk shows its title, a severity icon with a text equivalent, and
   its file paths without lines; an expand button shows the explanation. A path that is a changed
   file of the pull request opens Files changed; any other path (blast radius files) is plain text.
   Every model-written text renders as React text: never Markdown or HTML. */
"use client";

import { useId, useState } from "react";
import { useTranslations } from "next-intl";
import { Icon, SectionLabel, Skeleton } from "@devdigest/ui";
import type { Risk, RiskSeverity } from "@devdigest/shared/contracts/brief";
import { shortenMiddle } from "../briefText";
import styles from "./RiskAreasList.module.css";

export interface RiskAreasListProps {
  risks: readonly Risk[];
  /** Paths of the pull request's changed files; only these open Files changed. */
  changedFiles?: readonly string[];
  /** Opens a changed file in Files changed. Without it every path is plain text. */
  onOpenFile?: (path: string) => void;
  /** A generation runs: show a skeleton in place of the risks (AC-3). */
  loading?: boolean;
}

const SEVERITY_ICON: Record<RiskSeverity, typeof Icon.Shield> = {
  high: Icon.Shield,
  medium: Icon.Workflow,
  low: Icon.Zap,
};

export function RiskAreasList({
  risks,
  changedFiles = [],
  onOpenFile,
  loading = false,
}: RiskAreasListProps) {
  const t = useTranslations("brief");
  const changed = new Set(changedFiles);
  return (
    <div className={styles.root}>
      <SectionLabel icon="AlertTriangle">{t("riskAreas.title")}</SectionLabel>
      {loading ? (
        <div
          className={styles.skeleton}
          role="group"
          aria-label={t("riskAreas.title")}
          aria-busy="true"
        >
          <Skeleton height={36} width="55%" />
          <Skeleton height={36} width="45%" />
        </div>
      ) : risks.length === 0 ? (
        <p className={styles.empty}>{t("noRisks")}</p>
      ) : (
        <ul className={styles.list} role="list" aria-label={t("riskAreas.title")}>
          {risks.map((risk, index) => (
            <RiskItem
              key={`${index}-${risk.title}`}
              risk={risk}
              openFile={(path) => (onOpenFile && changed.has(path) ? () => onOpenFile(path) : null)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function RiskItem({
  risk,
  openFile,
}: {
  risk: Risk;
  openFile: (path: string) => (() => void) | null;
}) {
  const t = useTranslations("brief");
  const [expanded, setExpanded] = useState(false);
  const explanationId = useId();
  const SeverityIcon = SEVERITY_ICON[risk.severity];
  return (
    <li className={styles.item} data-severity={risk.severity}>
      <div className={styles.head}>
        <div className={styles.body}>
          <p className={styles.title}>
            <SeverityIcon className={styles.icon} size={14} aria-hidden="true" />
            <span className={styles.visuallyHidden}>{t(`severity.${risk.severity}`)} </span>
            <span>{risk.title}</span>
          </p>
          {risk.file_refs.length > 0 && (
            <ul className={styles.paths}>
              {risk.file_refs.map((path, index) => {
                const open = openFile(path);
                return (
                  <li key={`${index}-${path}`}>
                    {open ? (
                      <button
                        type="button"
                        className={`${styles.path} ${styles.pathButton} mono`}
                        title={path}
                        aria-label={t("riskAreas.openFile", { path })}
                        onClick={open}
                      >
                        {shortenMiddle(path)}
                      </button>
                    ) : (
                      <span className={`${styles.path} mono`} title={path}>
                        {shortenMiddle(path)}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <button
          type="button"
          className={styles.toggle}
          aria-expanded={expanded}
          aria-controls={explanationId}
          aria-label={t(expanded ? "riskAreas.collapse" : "riskAreas.expand", {
            title: risk.title,
          })}
          onClick={() => setExpanded((open) => !open)}
        >
          <Icon.ChevronDown
            size={14}
            aria-hidden="true"
            className={expanded ? styles.chevronOpen : undefined}
          />
        </button>
      </div>
      <div id={explanationId} className={styles.explanation}>
        {expanded && <p>{risk.explanation}</p>}
      </div>
    </li>
  );
}
