"use client";

import { useTranslations } from "next-intl";
import type { EvalAgentDashboard } from "@devdigest/shared/contracts/eval";
import { ErrorState, Skeleton } from "@devdigest/ui";
import { RunHistory } from "@/components/evals";
import { useAgents } from "@/lib/hooks/agents";
import { isRunActive, useAgentEvalDashboard, type EvalPeriodDays } from "@/lib/hooks/evals";
import { DashboardBanner } from "./DashboardBanner";
import { DashboardHeader } from "./DashboardHeader";
import { MetricCards } from "./MetricCards";
import { RunEval } from "./RunEval";
import { TrendsChart } from "./TrendsChart";
import { s } from "./styles";

/** An agent's eval dashboard (EP AC-61..AC-67, design-03): the agent picker, the period filter,
    "Run eval", the banner, metric cards with sparklines, the trends chart and the run history
    with Compare. The dashboard read polls while a run is active (AC-35). */
export function AgentDashboard({ agentId, days }: { agentId: string; days: EvalPeriodDays }) {
  const agents = useAgents();
  const board = useAgentEvalDashboard(agentId, days);
  const runActive = board.data?.runs.some(isRunActive) ?? false;

  return (
    <div style={s.page}>
      <DashboardHeader
        agentId={agentId}
        days={days}
        agents={agents.data}
        board={board.data}
        actions={
          <RunEval agentId={agentId} ready={board.data !== undefined} runActive={runActive} />
        }
      />
      <DashboardBody board={board} />
    </div>
  );
}

interface BoardState {
  data: EvalAgentDashboard | undefined;
  isError: boolean;
  error: Error | null;
  refetch: () => unknown;
}

function DashboardBody({ board }: { board: BoardState }) {
  const t = useTranslations("eval.agentDashboard");
  if (board.isError) {
    return (
      <ErrorState
        title={t("error")}
        body={board.error?.message}
        onRetry={() => void board.refetch()}
      />
    );
  }
  if (!board.data) {
    return (
      <div role="status" aria-label={t("loading")}>
        <Skeleton height={320} />
      </div>
    );
  }
  return (
    <>
      <DashboardBanner alert={board.data.alert} />
      <MetricCards board={board.data} />
      <TrendsChart trend={board.data.trend} />
      <RunHistory runs={board.data.runs} />
    </>
  );
}
