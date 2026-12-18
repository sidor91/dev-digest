/* Multi-agent results page (spec SPEC-2026-12-17-multi-agent-review, "Results page"): reads the
   multi-run (polled every 2 s while in progress, AC-48 and AC-49), shows the header, the chosen
   mode, "Where agents disagree" under both modes (AC-61) and the run trace drawer, and owns the
   cancel and finding actions. */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { EmptyState, ErrorState, Skeleton } from "@devdigest/ui";
import type { MultiRunColumn, MultiRunRead } from "@devdigest/shared";
import RunTraceDrawer from "@/components/review-run/RunTraceDrawer";
import { ApiError } from "@/lib/api";
import { useCancelRuns, useMultiRun } from "@/lib/hooks/multi-run";
import { isActiveRunStatus } from "@/lib/run-status";
import { ColumnsView } from "../ColumnsView/ColumnsView";
import { DisagreeBlock } from "../DisagreeBlock/DisagreeBlock";
import { TabsView, type TabsViewProps } from "../TabsView/TabsView";
import { hasActiveRun, type ViewMode } from "../helpers";
import { ResultsHeader } from "./ResultsHeader";
import { useFindingActions } from "./useFindingActions";
import { useViewMode } from "./useViewMode";
import styles from "./ResultsPage.module.css";

export function ResultsPage({ id }: { id: string }) {
  const t = useTranslations("runs.results");
  const { data: run, isLoading, error, refetch } = useMultiRun(id);

  if (isLoading) return <Skeleton height={320} />;
  // A failed background refetch keeps the previous data: stay on the loaded page and only note it.
  if (run) return <LoadedResults run={run} refreshFailed={error !== null} />;
  if (error instanceof ApiError && error.status === 404) {
    return <EmptyState icon="Search" title={t("notFound.title")} body={t("notFound.body")} />;
  }
  return <ErrorState title={t("loadError")} onRetry={() => void refetch()} />;
}

function LoadedResults({ run, refreshFailed }: { run: MultiRunRead; refreshFailed: boolean }) {
  const t = useTranslations("runs.results");
  const [mode, setMode] = useViewMode();
  const [traceRunId, setTraceRunId] = React.useState<string | null>(null);
  const cancel = useCancelRuns(run.id);
  const findingActions = useFindingActions(run.id, run.pr_id);
  const traceColumn = run.columns.find((column) => column.run_id === traceRunId) ?? null;

  function cancelRuns(columns: MultiRunColumn[]) {
    cancel.mutate(columns.map(({ run_id, status }) => ({ run_id, status })));
  }

  return (
    <div className={styles.page}>
      <ResultsHeader
        run={run}
        mode={mode}
        onModeChange={setMode}
        onCancelAll={hasActiveRun(run.columns) ? () => cancelRuns(run.columns) : undefined}
        cancelling={cancel.isPending}
      />
      {refreshFailed && (
        <p role="status" className={styles.refreshNote}>
          {t("refreshError")}
        </p>
      )}
      <ModeContent
        mode={mode}
        run={run}
        actionErrors={findingActions.errors}
        onOpenTrace={(column) => setTraceRunId(column.run_id)}
        onCancel={(column) => cancelRuns([column])}
        onFindingAction={(findingId, action) => void findingActions.act([findingId], action)}
        onClusterAction={findingActions.act}
      />
      <DisagreeBlock columns={run.columns} clusters={run.clusters} />
      {traceColumn && (
        <RunTraceDrawer
          key={traceColumn.run_id}
          runId={traceColumn.run_id}
          running={isActiveRunStatus(traceColumn.status)}
          agentName={traceColumn.agent_name}
          prNumber={run.pr_number}
          findings={traceColumn.findings}
          onClose={() => setTraceRunId(null)}
        />
      )}
    </div>
  );
}

type ModeContentProps = TabsViewProps & { mode: ViewMode };

function ModeContent({ mode, onClusterAction, ...columnsProps }: ModeContentProps) {
  if (mode === "columns") return <ColumnsView {...columnsProps} />;
  return <TabsView {...columnsProps} onClusterAction={onClusterAction} />;
}
