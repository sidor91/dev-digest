"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import type { EvalDashboardOverview, EvalRunAllResponse } from "@devdigest/shared/contracts/eval";
import { EmptyState, ErrorState, Icon, Skeleton } from "@devdigest/ui";
import { PageContainer } from "@/components/page-shell";
import { DEFAULT_EVAL_PERIOD_DAYS, useEvalDashboard } from "@/lib/hooks/evals";
import { AgentRow } from "./AgentRow";
import { RecentRuns } from "./RecentRuns";
import { RunAllAgents } from "./RunAllAgents";
import { RunAllReport } from "./RunAllReport";
import { s } from "./styles";

/** The Eval Dashboard (EP AC-59, design-02): every agent with an eval case or run, the recent runs
    of all agents, and "Run all agents" (AC-22, AC-60). The period is the default 30 days. */
export function EvalOverview() {
  const t = useTranslations("eval.overview");
  const overview = useEvalDashboard(DEFAULT_EVAL_PERIOD_DAYS);
  const [report, setReport] = useState<EvalRunAllResponse | null>(null);

  return (
    <PageContainer
      title={t("title")}
      subtitle={t("subtitle", { days: DEFAULT_EVAL_PERIOD_DAYS })}
      actions={
        <div style={s.actions}>
          <RunAllAgents ready={overview.data !== undefined} onStarted={setReport} />
        </div>
      }
    >
      <div style={s.page}>
        {report && <RunAllReport result={report} onDismiss={() => setReport(null)} />}
        <OverviewBody overview={overview} />
      </div>
    </PageContainer>
  );
}

interface OverviewState {
  data: EvalDashboardOverview | undefined;
  isError: boolean;
  error: Error | null;
  refetch: () => unknown;
}

function OverviewBody({ overview }: { overview: OverviewState }) {
  const t = useTranslations("eval.overview");
  if (overview.isError) {
    return (
      <ErrorState
        title={t("error")}
        body={overview.error?.message}
        onRetry={() => void overview.refetch()}
      />
    );
  }
  if (!overview.data) {
    return (
      <div role="status" aria-label={t("loading")}>
        <Skeleton height={240} />
      </div>
    );
  }
  const { agents, recent_runs: recentRuns, period_days: days } = overview.data;
  if (agents.length === 0) {
    return <EmptyState icon="Gauge" title={t("empty.title")} body={t("empty.body")} />;
  }
  return (
    <>
      <section aria-label={t("agentsHeading")} style={s.section}>
        <h2 style={s.sectionLabel}>
          <Icon.Cpu size={14} aria-hidden />
          {t("agentsHeading")}
        </h2>
        <ul style={s.list}>
          {agents.map((agent) => (
            <AgentRow key={agent.agent_id} agent={agent} />
          ))}
        </ul>
      </section>
      <RecentRuns runs={recentRuns} days={days} />
    </>
  );
}
