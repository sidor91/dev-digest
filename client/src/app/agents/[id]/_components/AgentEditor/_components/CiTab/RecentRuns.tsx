"use client";

import React from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Badge } from "@devdigest/ui";
import type { CiRun } from "@devdigest/shared";
import { verdictColors } from "@/lib/ci-runs";
import { safeGithubUrl } from "@/lib/github-urls";
import { RelativeTime } from "./RelativeTime";
import { recentRuns } from "./helpers";
import { s } from "./styles";

const HEADING_ID = "ci-recent-runs";

function RunRow({ run }: { run: CiRun }) {
  const t = useTranslations("ci.runs");
  const colors = verdictColors(run.verdict);
  const prUrl = safeGithubUrl(run.pr_url);
  const pullRequest = run.pr_number == null ? null : `#${run.pr_number}`;
  return (
    <li style={s.row}>
      <Badge color={colors.color} bg={colors.bg} dot>
        {t(`verdict.${run.verdict}`)}
      </Badge>
      <span className="mono" style={s.repoName} title={run.repo}>
        {run.repo}
      </span>
      {pullRequest && prUrl && (
        <a href={prUrl} target="_blank" rel="noopener noreferrer" className="mono" style={s.link}>
          {pullRequest}
        </a>
      )}
      {pullRequest && !prUrl && (
        <span className="mono" style={s.muted}>
          {pullRequest}
        </span>
      )}
      <span style={s.muted}>
        <RelativeTime iso={run.ran_at} />
      </span>
    </li>
  );
}

/** The agent's newest CI runs (AC-56), with a way to the full CI Runs page. Everything from GitHub
    is shown as text; only github.com URLs become links (AC-59). */
export function RecentRuns({ runs }: { runs: CiRun[] }) {
  const t = useTranslations("ci.ciTab");
  const shown = recentRuns(runs);
  if (shown.length === 0) return null;
  return (
    <section aria-labelledby={HEADING_ID} style={s.runsSection}>
      <h3 id={HEADING_ID} style={s.h3}>
        {t("recentRuns")}
      </h3>
      <ul style={s.list}>
        {shown.map((run) => (
          <RunRow key={run.id} run={run} />
        ))}
      </ul>
      <Link href="/ci-runs" style={s.allRunsLink}>
        {t("viewAllRuns")}
      </Link>
    </section>
  );
}
