"use client";

import React from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Badge, Icon, SEV } from "@devdigest/ui";
import type { CiRun } from "@devdigest/shared";
import { safeGithubUrl } from "@/lib/github-urls";
import { verdictColors } from "@/lib/ci-runs";
import { NO_VALUE, findingCounts, formatCost, formatDuration } from "./helpers";
import { s } from "./styles";

const COLUMN_WIDTHS = [140, 170, 260, 150, 100, 130, 80, 80, 90];

/** A GitHub link, or the plain text when the URL is not a github.com one (AC-59). */
function GithubLink({ url, children }: { url: string | null; children: React.ReactNode }) {
  const href = safeGithubUrl(url);
  if (!href) return <>{children}</>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" style={s.link}>
      {children}
    </a>
  );
}

function PullRequestCell({ run }: { run: CiRun }) {
  if (run.pr_number == null) return <span style={s.muted}>{NO_VALUE}</span>;
  const label = `#${run.pr_number}`;
  return (
    <span style={s.clip} title={run.pr_title ?? undefined}>
      <span className="mono" style={s.prNumber}>
        <GithubLink url={run.pr_url}>{label}</GithubLink>
      </span>
      {run.pr_title}
    </span>
  );
}

function FindingsCell({ run }: { run: CiRun }) {
  const t = useTranslations("ci.runs");
  const counts = findingCounts(run);
  if (counts.length === 0) return <span style={s.muted}>{NO_VALUE}</span>;
  return (
    <div style={s.counts}>
      {counts.map(({ severity, count }) => {
        const Glyph = Icon[SEV[severity].icon];
        return (
          <span
            key={severity}
            style={{ ...s.count, color: SEV[severity].c }}
            aria-label={t("findingsCount", { count, severity: t(`severity.${severity}`) })}
          >
            <Glyph size={12} />
            <span className="tnum">{count}</span>
          </span>
        );
      })}
    </div>
  );
}

function RunRow({ run }: { run: CiRun }) {
  const t = useTranslations("ci.runs");
  const format = useFormatter();
  const colors = verdictColors(run.verdict);
  const reason = run.verdict === "error" ? run.error_reason : null;
  const cell = { ...s.td, ...(reason ? s.tdNoBorder : {}) };
  return (
    <>
      <tr>
        <td style={cell}>
          <span className="mono" style={s.mono}>
            {format.dateTime(new Date(run.ran_at), { dateStyle: "medium", timeStyle: "short" })}
          </span>
        </td>
        <td style={cell}>
          <span style={s.clip} title={run.repo}>
            {run.repo}
          </span>
        </td>
        <td style={cell}>
          <PullRequestCell run={run} />
        </td>
        <td style={cell}>
          <span style={s.clip} title={run.agent}>
            {run.agent}
          </span>
        </td>
        <td style={cell}>
          <Badge color={colors.color} bg={colors.bg} dot>
            {t(`verdict.${run.verdict}`)}
          </Badge>
        </td>
        <td style={cell}>
          <FindingsCell run={run} />
        </td>
        <td style={cell}>
          <span className="mono tnum">{formatCost(run.cost_usd)}</span>
        </td>
        <td style={cell}>
          <span className="tnum">{formatDuration(run.duration_s)}</span>
        </td>
        <td style={cell}>
          {safeGithubUrl(run.github_url) ? (
            <GithubLink url={run.github_url}>{t("viewRun")}</GithubLink>
          ) : (
            <span style={s.muted}>{NO_VALUE}</span>
          )}
        </td>
      </tr>
      {reason && (
        <tr>
          <td colSpan={COLUMN_WIDTHS.length} style={s.reasonCell}>
            {reason}
          </td>
        </tr>
      )}
    </>
  );
}

/** The collected runs, in the order given (the page sorts them newest first). */
export function RunsTable({ runs }: { runs: CiRun[] }) {
  const t = useTranslations("ci.runs.table");
  const columns = [
    "timestamp",
    "repository",
    "pullRequest",
    "agent",
    "verdict",
    "findings",
    "cost",
    "duration",
    "run",
  ] as const;
  return (
    <div style={s.tableWrap}>
      <table style={s.table}>
        <colgroup>
          {COLUMN_WIDTHS.map((w, i) => (
            <col key={columns[i]} style={{ width: w }} />
          ))}
        </colgroup>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c} scope="col" style={s.th}>
                {t(c)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {runs.map((run) => (
            <RunRow key={run.id} run={run} />
          ))}
        </tbody>
      </table>
    </div>
  );
}
