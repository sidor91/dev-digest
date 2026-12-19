"use client";

import Link from "next/link";
import { useTimeZone, useTranslations } from "next-intl";
import type { EvalRun } from "@devdigest/shared/contracts/eval";
import { formatStartTime, RunStatusBadge, RunVersion } from "@/components/evals";
import { passedText, runRates } from "@/components/evals/helpers";
import { s as table } from "@/components/evals/styles";
import { METRIC_COLOR } from "../metricColors";
import { RateBar } from "./RateBar";
import { s } from "./styles";

const COLUMNS = [
  "agent",
  "startedAt",
  "version",
  "recall",
  "precision",
  "grounding",
  "passed",
  "status",
] as const;

/** EP AC-59: the recent runs of all agents, newest first as the server orders them (at most 10),
    each with its status and, while it is active, its progress (AC-35). */
export function RecentRuns({ runs, days }: { runs: readonly EvalRun[]; days: number }) {
  const t = useTranslations("eval.overview");
  return (
    <section aria-label={t("recentRegion")} style={s.section}>
      <h2 style={s.sectionLabel}>{t("recentHeading")}</h2>
      {runs.length === 0 ? (
        <p style={table.muted}>{t("recentEmpty", { days })}</p>
      ) : (
        <RecentRunsTable runs={runs} />
      )}
    </section>
  );
}

function RecentRunsTable({ runs }: { runs: readonly EvalRun[] }) {
  const t = useTranslations("eval.overview");
  return (
    <div style={table.tableWrap}>
      <table aria-label={t("recentRegion")} style={table.table}>
        <thead>
          <tr>
            {COLUMNS.map((column) => (
              <th key={column} style={table.th}>
                {t(`columns.${column}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {runs.map((run) => (
            <RecentRunRow key={run.id} run={run} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function RecentRunRow({ run }: { run: EvalRun }) {
  const timeZone = useTimeZone();
  const rates = runRates(run);

  return (
    <tr>
      <td style={table.td}>
        <Link
          href={`/evals/${encodeURIComponent(run.agent_id)}`}
          title={run.agent_name}
          style={s.agentCell}
        >
          {run.agent_name}
        </Link>
      </td>
      <td style={table.tdMono}>
        <time dateTime={run.started_at}>{formatStartTime(run.started_at, timeZone)}</time>
      </td>
      <td style={table.tdMono}>
        <RunVersion run={run} />
      </td>
      <td style={table.td}>
        <RateBar rate={rates.recall} color={METRIC_COLOR.recall} />
      </td>
      <td style={table.td}>
        <RateBar rate={rates.precision} color={METRIC_COLOR.precision} />
      </td>
      <td style={table.td}>
        <RateBar rate={rates.grounding} color={METRIC_COLOR.grounding} />
      </td>
      <td style={table.tdMono}>{passedText(run)}</td>
      <td style={table.td}>
        <RunStatusBadge run={run} />
      </td>
    </tr>
  );
}
