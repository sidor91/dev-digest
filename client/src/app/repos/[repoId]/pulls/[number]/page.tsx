/* PR Detail — /repos/:repoId/pulls/:number. F2 shell extended by A2 with:
   - Findings panel (VerdictBanner + FindingCards)
   - RunReviewDropdown (run all / a specific agent) + live SSE RunStatus
   - Basic file-by-file diff viewer in the Files tab
   Tab state lives in query (?tab), and the Files changed target in ?file and ?line. */
"use client";

import React from "react";
import { useParams } from "next/navigation";
import { Skeleton, ErrorState } from "@devdigest/ui";
import { AppShell } from "../../../../../components/app-shell";
import { RepoNotFound } from "@/components/repo-not-found";
import { PrDetailHeader } from "./_components/PrDetailHeader";
import { OverviewTab } from "./_components/OverviewTab";
import { FindingsTab } from "./_components/FindingsTab";
import { DiffTab } from "./_components/DiffTab";
import RunTraceDrawer from "@/components/review-run/RunTraceDrawer";
import { usePullDetail, usePulls } from "../../../../../lib/hooks";
import { useQueryClient } from "@tanstack/react-query";
import {
  usePrReviews,
  useCancelRun,
  usePrActiveRuns,
  useDeleteRun,
  usePullIntent,
  useGeneratePullIntent,
  usePullSmartDiff,
} from "../../../../../lib/hooks/reviews";
import { useActiveRepo, useRepoNotFound } from "../../../../../lib/repo-context";
import { ApiError } from "../../../../../lib/api";
import { githubPrUrl } from "../../../../../lib/github-urls";
import { useTrackedRuns } from "./_components/useTrackedRuns/useTrackedRuns";
import { usePrPageUrl } from "./_components/usePrPageUrl/usePrPageUrl";
import type { FindingRecord } from "@devdigest/shared";

export default function PRDetailPage() {
  const params = useParams<{ repoId: string; number: string }>();
  const { repoId, number } = params;
  const url = usePrPageUrl(`/repos/${repoId}/pulls/${number}`);
  const { activeRepo } = useActiveRepo();
  const repoNotFound = useRepoNotFound(repoId);
  // The route is keyed by PR number, but every PR API is keyed by the row's
  // uuid — resolve number → uuid via the (cached) pulls list before fetching.
  const { data: pulls, isLoading: pullsLoading } = usePulls(repoId);
  const prId = pulls?.find((p) => p.number === Number(number))?.id ?? null;
  const {
    data: pr,
    isLoading: detailLoading,
    isError,
    error,
    refetch,
    dataUpdatedAt: detailUpdatedAt,
  } = usePullDetail(prId);

  const isLoading = pullsLoading || (prId != null && detailLoading);
  const { data: reviews, refetch: refetchReviews } = usePrReviews(prId);
  usePullSmartDiff(pr ? prId : null);

  // Live run tracking is SERVER-SOURCED (agent_runs status='running'): survives
  // navigation AND reload, and self-clears via polling when runs finish.
  const qc = useQueryClient();
  const {
    data: activeRuns,
    isPending: activeRunsPending,
    dataUpdatedAt: runsUpdatedAt,
  } = usePrActiveRuns(prId);
  const onTrackedDone = React.useCallback(() => {
    if (!prId) return;
    void qc.invalidateQueries({ queryKey: ["reviews", prId] });
    void qc.invalidateQueries({ queryKey: ["smart-diff", prId] });
  }, [prId, qc]);
  const tracked = useTrackedRuns(prId, activeRuns, onTrackedDone);
  const prRuns = tracked.runs;
  const [diffVisibility, setDiffVisibility] = React.useState<boolean | null>(null);
  React.useEffect(() => {
    setDiffVisibility(null);
  }, [prId]);
  React.useEffect(() => {
    if (prId && detailUpdatedAt) void qc.invalidateQueries({ queryKey: ["smart-diff", prId] });
  }, [prId, detailUpdatedAt, qc]);
  const deleteRun = useDeleteRun(prId);
  const liveRunIds = (activeRuns ?? []).map((r) => r.run_id);
  const reviewRunning = liveRunIds.length > 0;
  const { data: intent, isError: intentError } = usePullIntent(
    pr ? prId : null,
    reviewRunning,
    Math.max(detailUpdatedAt, runsUpdatedAt),
  );
  const generateIntent = useGeneratePullIntent(prId);
  const cancel = useCancelRun();
  const invalidateActiveRuns = () => {
    if (prId) qc.invalidateQueries({ queryKey: ["pr-active-runs", prId] });
  };
  // When a run settles (done OR failed) refresh the full run history too, so a
  // just-failed run shows up in "Run history" immediately — no page reload.
  const invalidateRunHistory = () => {
    if (prId) qc.invalidateQueries({ queryKey: ["pr-runs", prId] });
  };

  const { tab, trace: traceRunId, target: diffTarget, setParam, setTab, openFile } = url;
  const activeTraceRun = activeRuns?.find((run) => run.run_id === traceRunId);

  // Reviews come newest-first; each is its own run (grouped into accordions).
  const runs = reviews ?? [];
  const allFindings: FindingRecord[] = React.useMemo(
    () => (reviews ?? []).flatMap((r) => r.findings),
    [reviews],
  );
  const lethalTrifecta = allFindings.filter((f) => f.kind === "lethal_trifecta");
  const findingsCount = allFindings.length;

  const repoName = activeRepo?.full_name ?? repoId;
  // The real "owner/repo" (null until the repo is loaded) — used to build
  // github.com deep-links for the header and finding file references.
  const repoFullName = activeRepo?.full_name ?? null;
  const crumb = [
    { label: repoName, mono: true, href: `/repos/${repoId}/pulls` },
    { label: "Pull Requests", href: `/repos/${repoId}/pulls` },
    { label: `#${number}`, mono: true },
  ];

  // Stale/unknown :repoId → friendly empty state instead of a 404 error.
  if (repoNotFound) {
    return (
      <AppShell crumb={crumb}>
        <RepoNotFound />
      </AppShell>
    );
  }

  if (isLoading) {
    return (
      <AppShell crumb={crumb}>
        <div
          style={{
            padding: "28px 32px",
            display: "flex",
            flexDirection: "column",
            gap: 16,
            maxWidth: 1080,
            margin: "0 auto",
          }}
        >
          <Skeleton height={28} width={420} />
          <Skeleton height={16} width={300} />
          <Skeleton height={200} />
        </div>
      </AppShell>
    );
  }

  if (isError || !pr) {
    return (
      <AppShell crumb={crumb}>
        <ErrorState
          fullScreen
          title="Couldn't load this pull request"
          body={error instanceof ApiError ? error.message : `PR #${number} could not be loaded.`}
          onRetry={() => refetch()}
        />
      </AppShell>
    );
  }

  return (
    <AppShell crumb={crumb}>
      <PrDetailHeader
        pr={pr}
        prId={prId}
        tab={tab}
        findingsCount={findingsCount}
        githubUrl={repoFullName ? githubPrUrl(repoFullName, pr.number) : null}
        onSetTab={setTab}
        onRunStart={() => setTab("findings")}
        onRunsStarted={(ids) => {
          tracked.add(ids);
          invalidateActiveRuns();
          invalidateRunHistory();
        }}
      />

      <div
        style={{
          padding: "24px 32px 44px",
          display: "flex",
          flexDirection: "column",
          gap: 24,
          maxWidth: 1080,
          margin: "0 auto",
        }}
      >
        {tab === "overview" && (
          <OverviewTab
            prBody={pr.body}
            intent={intent}
            generating={generateIntent.isPending}
            generationError={generateIntent.isError}
            onGenerate={() => generateIntent.mutate()}
            intentEvents={generateIntent.events}
            intentError={intentError}
            brief={{
              prId,
              reviews,
              changedFiles: pr.files.map((f) => f.path),
              onOpenFile: openFile,
            }}
            blast={{ prId, repoId, headSha: pr.head_sha, repoFullName }}
          />
        )}

        {tab === "findings" && (
          <FindingsTab
            prId={prId}
            liveRunIds={liveRunIds}
            reviewRunning={reviewRunning}
            lethalTrifecta={lethalTrifecta}
            runs={runs}
            prRuns={prRuns}
            prCommits={pr.commits}
            repoFullName={repoFullName}
            headSha={pr.head_sha}
            cancelMutation={cancel}
            onOpenTrace={(id) => setParam("trace", id)}
            onDelete={(id) => {
              if (window.confirm("Delete this run from history? (its logs are removed too)"))
                deleteRun.mutate(id);
            }}
            onRunDone={() => {
              invalidateActiveRuns();
              invalidateRunHistory();
              qc.invalidateQueries({ queryKey: ["pulls", repoId] });
              refetchReviews();
            }}
          />
        )}

        {tab === "diff" && (
          <DiffTab
            key={prId}
            visibility={diffVisibility}
            onVisibilityChange={setDiffVisibility}
            prId={prId}
            filesCount={pr.files_count}
            files={pr.files}
            canComment={pr.status === "open"}
            target={diffTarget}
          />
        )}
      </div>

      {prId && traceRunId && !activeRunsPending && (
        <RunTraceDrawer
          key={traceRunId}
          runId={traceRunId}
          running={!!activeTraceRun}
          prNumber={pr.number}
          findings={runs.find((r) => r.run_id === traceRunId)?.findings ?? []}
          agentName={
            activeTraceRun?.agent_name ??
            runs.find((r) => r.run_id === traceRunId)?.agent_name ??
            null
          }
          onClose={() => setParam("trace", null)}
        />
      )}
    </AppShell>
  );
}
