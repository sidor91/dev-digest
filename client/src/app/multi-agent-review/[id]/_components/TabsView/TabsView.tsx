/* Tabs mode of the multi-agent results page (AC-52): a first tab "All findings" with the number of
   clusters, then one tab per agent run with its name and score. The open tab is local state; the
   finding action errors live above it, in the results page, so they survive a tab switch. */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import type { MultiRunColumn, MultiRunRead } from "@devdigest/shared";
import type { ClusterAction, ClusterActionResult } from "@/lib/hooks/multi-run";
import { AgentTab } from "../AgentTab/AgentTab";
import { AllFindings } from "../AllFindings/AllFindings";
import { doneScore } from "../helpers";
import styles from "./TabsView.module.css";

/** Key of the "All findings" tab; agent tabs use their run id. */
const ALL_FINDINGS = "all";

export interface TabsViewProps {
  run: Pick<MultiRunRead, "columns" | "clusters">;
  /** Failure text per finding id from the last Accept or Dismiss on it. */
  actionErrors: Record<string, string>;
  onOpenTrace: (column: MultiRunColumn) => void;
  onCancel: (column: MultiRunColumn) => void;
  onFindingAction: (findingId: string, action: ClusterAction) => void;
  /** Accept or Dismiss every original of a cluster; resolves with the outcome per finding. */
  onClusterAction: (findingIds: string[], action: ClusterAction) => Promise<ClusterActionResult[]>;
}

export function TabsView({
  run,
  actionErrors,
  onOpenTrace,
  onCancel,
  onFindingAction,
  onClusterAction,
}: TabsViewProps) {
  const t = useTranslations("runs.tabs");
  const idPrefix = React.useId();
  const [selected, setSelected] = React.useState(ALL_FINDINGS);
  // An agent tab whose run is no longer in the read falls back to "All findings".
  const openColumn = run.columns.find((column) => column.run_id === selected) ?? null;
  const openKey = openColumn?.run_id ?? ALL_FINDINGS;
  const tabId = (key: string) => `${idPrefix}-tab-${key}`;
  const panelId = `${idPrefix}-panel`;

  return (
    <div className={styles.tabs}>
      <div role="tablist" aria-label={t("label")} className={styles.tablist}>
        <TabButton
          id={tabId(ALL_FINDINGS)}
          panelId={panelId}
          selected={openKey === ALL_FINDINGS}
          onSelect={() => setSelected(ALL_FINDINGS)}
        >
          {t("allFindings", { count: run.clusters.length })}
        </TabButton>
        {run.columns.map((column) => (
          <TabButton
            key={column.run_id}
            id={tabId(column.run_id)}
            panelId={panelId}
            selected={openKey === column.run_id}
            onSelect={() => setSelected(column.run_id)}
          >
            <AgentTabLabel column={column} />
          </TabButton>
        ))}
      </div>
      <div role="tabpanel" id={panelId} aria-labelledby={tabId(openKey)} className={styles.panel}>
        {openColumn ? (
          <AgentTab
            column={openColumn}
            clusters={run.clusters}
            actionErrors={actionErrors}
            onOpenTrace={() => onOpenTrace(openColumn)}
            onCancel={() => onCancel(openColumn)}
            onFindingAction={onFindingAction}
          />
        ) : (
          <AllFindings run={run} actionErrors={actionErrors} onClusterAction={onClusterAction} />
        )}
      </div>
    </div>
  );
}

interface TabButtonProps {
  id: string;
  panelId: string;
  selected: boolean;
  onSelect: () => void;
  children: React.ReactNode;
}

function TabButton({ id, panelId, selected, onSelect, children }: TabButtonProps) {
  return (
    <button
      type="button"
      role="tab"
      id={id}
      aria-selected={selected}
      aria-controls={selected ? panelId : undefined}
      className={styles.tab}
      onClick={onSelect}
    >
      {children}
    </button>
  );
}

/** An agent tab's name, truncated with the full name on hover, and its score once done. */
function AgentTabLabel({ column }: { column: MultiRunColumn }) {
  const score = doneScore(column);
  return (
    <>
      <span className={styles.tabName} title={column.agent_name}>
        {column.agent_name}
      </span>
      {score != null && <span className={`tnum ${styles.tabScore}`}>{score}</span>}
    </>
  );
}
