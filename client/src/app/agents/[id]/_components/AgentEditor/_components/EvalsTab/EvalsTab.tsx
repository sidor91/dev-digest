"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import type { EvalCaseListItem, EvalRun } from "@devdigest/shared/contracts/eval";
import { EmptyState, ErrorState, Icon, Skeleton } from "@devdigest/ui";
import { RunHistory } from "@/components/evals";
import { useAgentEvalDashboard, useEvalCases } from "@/lib/hooks/evals";
import { CaseRow } from "./CaseRow";
import { ActiveRun } from "./ActiveRun";
import { activeRun } from "@/components/evals/helpers";
import { passingCount } from "./helpers";
import { MetricsSection } from "./MetricCards";
import { RunControls } from "./RunControls";
import { s } from "./styles";
import type { CaseTrials } from "./useCaseTrials";

/** The Evals tab shows the history of the last 30 days (plan A5). */
const HISTORY_DAYS = 30;

/** Agent editor tab (EP AC-57): the latest finished run's metrics, the agent's eval cases with
    their actions, "Run evals", and the run history with comparison. `trials` holds the row trials
    (`useCaseTrials`) above the editor's tabs, so they outlive a tab switch (AC-21). */
export function EvalsTab({ agentId, trials }: { agentId: string; trials: CaseTrials }) {
  const cases = useEvalCases(agentId);
  const board = useAgentEvalDashboard(agentId, HISTORY_DAYS);
  const active = activeRun(board.data?.runs);

  return (
    <div style={s.tab}>
      <MetricsSection agentId={agentId} board={board} />
      {active && <ActiveRun run={active} />}
      <CasesSection agentId={agentId} cases={cases} runs={board.data?.runs} trials={trials} />
      <RunHistory runs={board.data?.runs} />
    </div>
  );
}

interface CasesState {
  data: EvalCaseListItem[] | undefined;
  isError: boolean;
  error: Error | null;
  refetch: () => unknown;
}

function CasesSection({
  agentId,
  cases,
  runs,
  trials,
}: {
  agentId: string;
  cases: CasesState;
  runs: readonly EvalRun[] | undefined;
  trials: CaseTrials;
}) {
  const t = useTranslations("eval.evalsTab");
  const passing = cases.data && cases.data.length > 0 ? passingCount(cases.data) : null;
  const newCaseHref = `/agents/${encodeURIComponent(agentId)}/evals/new`;

  return (
    <section aria-label={t("casesRegion")} style={s.section}>
      <div style={s.sectionHeader}>
        <h2 style={s.heading}>{t("casesHeading")}</h2>
        {passing && <span style={s.passing}>{t("passing", passing)}</span>}
        <div style={s.actions}>
          <RunControls
            agentId={agentId}
            caseCount={cases.data?.length}
            casesFailed={cases.isError}
            runs={runs}
          />
          <Link href={newCaseHref} style={s.primaryLink}>
            <Icon.Plus size={14} aria-hidden />
            {t("newCase")}
          </Link>
        </div>
      </div>
      <CasesBody agentId={agentId} cases={cases} trials={trials} />
    </section>
  );
}

function CasesBody({
  agentId,
  cases,
  trials,
}: {
  agentId: string;
  cases: CasesState;
  trials: CaseTrials;
}) {
  const t = useTranslations("eval.evalsTab");
  if (cases.isError) {
    return (
      <ErrorState
        title={t("casesError")}
        body={cases.error?.message}
        onRetry={() => void cases.refetch()}
      />
    );
  }
  if (!cases.data) {
    return (
      <div role="status" aria-label={t("loadingCases")}>
        <Skeleton height={64} />
      </div>
    );
  }
  if (cases.data.length === 0) {
    return <EmptyState icon="FlaskConical" title={t("empty.title")} body={t("empty.body")} />;
  }
  return (
    <ul aria-label={t("casesRegion")} style={s.list}>
      {cases.data.map((item) => (
        <CaseRow key={item.id} agentId={agentId} item={item} trials={trials} />
      ))}
    </ul>
  );
}
