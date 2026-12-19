"use client";

import Link from "next/link";
import { useTimeZone, useTranslations } from "next-intl";
import type { EvalDashboardOverview, EvalRun } from "@devdigest/shared/contracts/eval";
import { Badge, Icon, Sparkline } from "@devdigest/ui";
import { formatRate, formatStartTime, RunStatusBadge, versionLabel } from "@/components/evals";
import { passedText } from "@/components/evals/helpers";
import { runMetrics, sparklineValues } from "../helpers";
import { METRIC_COLOR, type DashboardMetric } from "../metricColors";
import { s } from "./styles";

type OverviewAgent = EvalDashboardOverview["agents"][number];

const METRICS: DashboardMetric[] = ["recall", "precision", "grounding"];

/** EP AC-59: one agent of the Eval Dashboard: its model, its latest run (version, start time,
    passed case-trials and status), a recall sparkline of the period and the metrics of its latest
    succeeded run, so a run in progress does not hide them (user decision R-C8). The row opens the
    agent's dashboard (AC-61). */
export function AgentRow({ agent }: { agent: OverviewAgent }) {
  const t = useTranslations("eval.overview");
  const metrics = runMetrics(agent.latest_finished);

  return (
    <li aria-label={agent.name}>
      <Link href={`/evals/${encodeURIComponent(agent.agent_id)}`} style={s.rowLink}>
        <span style={s.agentIcon} aria-hidden>
          <Icon.Cpu size={18} />
        </span>
        <div style={s.agentText}>
          <div style={s.agentTitle}>
            <span style={s.agentName} title={agent.name}>
              {agent.name}
            </span>
            <Badge mono>{agent.model}</Badge>
          </div>
          <LastRun latest={agent.latest} />
        </div>
        <RecallSparkline trend={agent.recall_trend} />
        <div style={s.metrics}>
          {METRICS.map((metric) => (
            <span key={metric} style={s.metric}>
              <span style={s.metricLabel}>{t(`metrics.${metric}`)}</span>
              <span className="tnum" style={s.metricValue(METRIC_COLOR[metric])}>
                {metrics[metric]}
              </span>
            </span>
          ))}
        </div>
        <Icon.ChevronRight size={16} style={s.chevron} aria-hidden />
      </Link>
    </li>
  );
}

function LastRun({ latest }: { latest: EvalRun | null }) {
  const t = useTranslations("eval.overview");
  const tRuns = useTranslations("eval.runs");
  const timeZone = useTimeZone();
  if (!latest) return <span style={s.lastRun}>{t("noRuns")}</span>;

  const skillsChanged = latest.skills_changed_since_same_version
    ? tRuns("skillsChanged", { version: latest.config.agent_version })
    : undefined;
  return (
    <span style={s.lastRun}>
      <span title={skillsChanged}>
        {t("lastRun", {
          version: versionLabel(latest),
          time: formatStartTime(latest.started_at, timeZone),
          passed: passedText(latest),
        })}
      </span>
      <RunStatusBadge run={latest} />
    </span>
  );
}

/** The recall of the agent's finished runs in the period; nothing without one. */
function RecallSparkline({ trend }: { trend: readonly (number | null)[] }) {
  const t = useTranslations("eval.overview");
  const values = sparklineValues(trend);
  const label = t("recallTrend", {
    values: trend
      .filter((rate) => rate !== null)
      .map(formatRate)
      .join(", "),
  });
  return (
    <span style={s.sparkline}>
      {values.length > 0 && (
        <span role="img" aria-label={label}>
          <Sparkline data={values} color={METRIC_COLOR.recall} w={88} h={28} />
        </span>
      )}
    </span>
  );
}
