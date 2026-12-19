/* One cluster of "All findings" (AC-53): severity, title, file and line range, one chip per agent,
   the cluster's status (AC-55, mixed per AC-57), Accept and Dismiss for every original, an error
   after a partial failure (AC-56), and the originals when expanded. Finding text is untrusted
   model output: titles, paths and agent names are plain text. */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { SEV, SeverityBadge } from "@devdigest/ui";
import type { MultiRunCluster } from "@devdigest/shared";
import { lineLabel } from "@/components/review-run/FindingCard/helpers";
import type { ClusterAction, ClusterActionResult } from "@/lib/hooks/multi-run";
import { clusterStatus, type ClusterAgent } from "../helpers";
import { ClusterStatusLabel } from "./ClusterStatusLabel";
import { OriginalFinding } from "./OriginalFinding";
import styles from "./AllFindings.module.css";

export interface ClusterRowProps {
  cluster: MultiRunCluster;
  /** One chip per agent run with a finding in the cluster. */
  agents: ClusterAgent[];
  /** Agent name per run id, for the originals. */
  agentNames: Map<string, string>;
  actionErrors: Record<string, string>;
  onAction: (action: ClusterAction) => Promise<ClusterActionResult[]>;
}

export function ClusterRow({
  cluster,
  agents,
  agentNames,
  actionErrors,
  onAction,
}: ClusterRowProps) {
  const t = useTranslations("runs.allFindings");
  const titleId = React.useId();
  const [expanded, setExpanded] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const status = clusterStatus(cluster.findings);
  const failedCount = cluster.findings.filter((finding) => actionErrors[finding.id]).length;
  const location = t("location", { file: cluster.file, lines: lineLabel(cluster) });
  const edgeColor = SEV[cluster.severity]?.c ?? "var(--border)";

  /** Apply the action to every original; open the originals when it failed for some (AC-56). */
  async function applyToCluster(action: ClusterAction) {
    setBusy(true);
    try {
      const results = await onAction(action);
      if (results.some((result) => !result.ok)) setExpanded(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <article
      aria-labelledby={titleId}
      className={styles.cluster}
      style={{ borderLeftColor: edgeColor }}
    >
      <div className={styles.clusterHeader}>
        <button
          type="button"
          aria-expanded={expanded}
          className={styles.toggle}
          onClick={() => setExpanded((open) => !open)}
        >
          <SeverityBadge severity={cluster.severity} />
          <span
            id={titleId}
            className={`${styles.clusterTitle} ${styles.truncate}`}
            title={cluster.title}
          >
            {cluster.title}
          </span>
          <span className={`mono ${styles.location} ${styles.truncate}`} title={location}>
            {location}
          </span>
        </button>
        <ul aria-label={t("agents")} className={styles.chips}>
          {agents.map((agent) => (
            <li
              key={agent.runId}
              className={`${styles.chip} ${styles.truncate}`}
              title={agent.name}
            >
              {agent.name}
            </li>
          ))}
        </ul>
        <ClusterStatusLabel status={status} />
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.actionButton}
            aria-pressed={status.status === "accepted"}
            disabled={busy}
            onClick={() => void applyToCluster("accept")}
          >
            {t("accept")}
          </button>
          <button
            type="button"
            className={styles.actionButton}
            aria-pressed={status.status === "dismissed"}
            disabled={busy}
            onClick={() => void applyToCluster("dismiss")}
          >
            {t("dismiss")}
          </button>
        </div>
      </div>
      {failedCount > 0 && (
        <p role="alert" className={styles.error}>
          {t("partialFailure", { failed: failedCount, total: cluster.findings.length })}
        </p>
      )}
      {expanded && (
        <ul aria-label={t("originals")} className={styles.originals}>
          {cluster.findings.map((finding) => (
            <OriginalFinding
              key={finding.id}
              finding={finding}
              agentName={agentNames.get(finding.run_id) ?? ""}
              actionError={actionErrors[finding.id]}
            />
          ))}
        </ul>
      )}
    </article>
  );
}
