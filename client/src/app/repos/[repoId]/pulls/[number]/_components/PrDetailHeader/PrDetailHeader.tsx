"use client";

import React from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Icon, Avatar, Badge, Button, Tabs } from "@devdigest/ui";
import { useLatestMultiRun } from "@/lib/hooks/multi-run";
import { AgentPicker } from "../AgentPicker";
import { s } from "./styles";
import type { PrDetail } from "@/lib/types";

const STATUS_COLOR: Record<string, string> = {
  merged: "var(--ok)",
  closed: "var(--stale)",
};

/** AC-33: a link to the results page of the pull request's latest multi-run, once it has one. */
function LatestMultiRunLink({ prId }: { prId: string }) {
  const t = useTranslations("prReview.runReview");
  const { data: latest } = useLatestMultiRun(prId);
  if (!latest) return null;
  return (
    <Link href={`/multi-agent-review/${latest.id}`} style={s.latestLink}>
      <Icon.Users size={13} style={{ flexShrink: 0 }} />
      {t("latestMultiRun")}
    </Link>
  );
}

interface PrDetailHeaderProps {
  pr: PrDetail;
  prId: string | null;
  tab: string;
  findingsCount: number;
  /** github.com PR URL; null when the repo's full_name isn't known yet. */
  githubUrl?: string | null;
  onSetTab: (tab: string) => void;
}

export function PrDetailHeader({
  pr,
  prId,
  tab,
  findingsCount,
  githubUrl,
  onSetTab,
}: PrDetailHeaderProps) {
  const statusColor = STATUS_COLOR[pr.status] ?? "var(--warn)";
  const mergedOrClosed = pr.status === "merged" || pr.status === "closed";

  return (
    <div style={s.root}>
      <div style={s.titleRow}>
        <div style={s.titleCol}>
          <h1 style={s.h1}>
            <span className="mono" style={s.prNumber}>
              #{pr.number}
            </span>
            {pr.title}
          </h1>
          <div style={s.meta}>
            <span style={s.authorChip}>
              <Avatar name={pr.author} size={17} />
              {pr.author}
            </span>
            <span style={s.branchChip}>
              <Icon.GitBranch size={13} style={{ color: "var(--text-muted)" }} />
              <span className="mono" style={s.branchMono}>
                {pr.branch}
              </span>
              <Icon.ArrowRight size={11} />
              <span className="mono" style={s.branchMono}>
                {pr.base}
              </span>
            </span>
            <span className="mono tnum">
              <span style={{ color: "var(--code-add-text)" }}>+{pr.additions}</span>{" "}
              <span style={{ color: "var(--code-del-text)" }}>−{pr.deletions}</span>
            </span>
            <Badge dot bg="transparent" color={statusColor}>
              {pr.status}
            </Badge>
          </div>
        </div>
        <div style={s.actions}>
          <Button
            kind="ghost"
            size="sm"
            icon="ExternalLink"
            disabled={!githubUrl}
            onClick={() => githubUrl && window.open(githubUrl, "_blank", "noopener,noreferrer")}
          >
            View on GitHub
          </Button>
          {prId && <LatestMultiRunLink prId={prId} />}
          {prId && <AgentPicker prId={prId} warnMerged={mergedOrClosed} />}
        </div>
      </div>
      {mergedOrClosed && (
        <div style={s.staleBanner}>
          <Icon.AlertTriangle size={13} style={{ color: "var(--warn)", flexShrink: 0 }} />
          <span>
            This PR is already {pr.status} — running a review is informational and won&apos;t affect
            the merged code.
          </span>
        </div>
      )}
      <Tabs
        value={tab}
        onChange={onSetTab}
        pad="0"
        tabs={[
          { key: "overview", label: "Overview", icon: "FileText" },
          {
            key: "findings",
            label: "Agent runs",
            icon: "AlertOctagon",
            count: findingsCount || undefined,
          },
          { key: "diff", label: "Files changed", icon: "Code", count: pr.files_count },
        ]}
      />
    </div>
  );
}
