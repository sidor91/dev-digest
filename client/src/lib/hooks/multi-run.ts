/* hooks/multi-run.ts — React Query hooks for a multi-agent review (multi-run).
     POST /pulls/:id/multi-agent-run         launch the picked agents as one multi-run
     GET  /multi-agent-runs/:id               columns, clusters with takes, totals
     GET  /pulls/:id/multi-agent-runs/latest  the newest multi-run's id, or 404
   Cancel and finding actions reuse POST /runs/:id/cancel and POST /findings/:id/(accept|dismiss),
   once per agent run or original finding. Types only: Next.js webpack cannot resolve the `.js`
   re-exports of the vendored `@devdigest/shared` index at runtime. */
"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  FindingActionKind,
  MultiRunLatest,
  MultiRunLaunchResponse,
  MultiRunRead,
} from "@devdigest/shared";
import { api, ApiError } from "../api";
import { isActiveRunStatus } from "../run-status";

/** Query identity of one multi-run's read, shared by the read and the mutations that change it. */
export function multiRunKey(id: string | null | undefined) {
  return ["multi-run", id] as const;
}

/** Query identity of a pull request's latest multi-run. */
export function latestMultiRunKey(prId: string | null | undefined) {
  return ["multi-run-latest", prId] as const;
}

/** Mutation identity of a launch, so other components can see one running. */
export const startMultiRunKey = ["multi-run", "start"] as const;

/** How often an in-progress multi-run is read again (spec AC-48: a change shows within 5 s). */
export const MULTI_RUN_POLL_MS = 2000;

export interface StartMultiRunInput {
  prId: string;
  /** Agents in the order the user listed them; the server dedupes. */
  agentIds: string[];
}

/** Launch a multi-run. Resolves when the server has queued the runs, before any of them ends. */
export function useStartMultiRun() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: startMultiRunKey,
    mutationFn: ({ prId, agentIds }: StartMultiRunInput) =>
      api.post<MultiRunLaunchResponse>(`/pulls/${prId}/multi-agent-run`, { agent_ids: agentIds }),
    // Not returned: a returned promise would hold `mutateAsync` until the re-reads answer.
    onSuccess: (_data, { prId }) => {
      void qc.invalidateQueries({ queryKey: latestMultiRunKey(prId) });
      void qc.invalidateQueries({ queryKey: ["pr-runs", prId] });
    },
  });
}

/** Read a multi-run; re-read every 2 s while it is in progress and stop once it is not. */
export function useMultiRun(id: string | null | undefined) {
  return useQuery({
    queryKey: multiRunKey(id),
    queryFn: () => api.get<MultiRunRead>(`/multi-agent-runs/${id}`),
    enabled: !!id,
    refetchInterval: (query) => (query.state.data?.in_progress ? MULTI_RUN_POLL_MS : false),
  });
}

/** The newest multi-run of a pull request, or `null` when it has none (the server answers 404). */
export function useLatestMultiRun(prId: string | null | undefined) {
  return useQuery({
    queryKey: latestMultiRunKey(prId),
    queryFn: async (): Promise<MultiRunLatest | null> => {
      try {
        return await api.get<MultiRunLatest>(`/pulls/${prId}/multi-agent-runs/latest`);
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }
    },
    enabled: !!prId,
  });
}

/** An agent run as the cancel action needs it: its id and current status. */
export interface CancellableRun {
  run_id: string;
  status: string | null;
}

/** Cancel every `queued` or `running` run of the list ("Cancel all", or one column's Cancel);
    ended runs get no request. Rejects with the first failure after every request has answered. */
export function useCancelRuns(multiRunId: string | null | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (runs: CancellableRun[]) => {
      const active = runs.filter((run) => isActiveRunStatus(run.status));
      const outcomes = await Promise.allSettled(
        active.map((run) => api.post<{ ok: boolean }>(`/runs/${run.run_id}/cancel`)),
      );
      const failed = outcomes.find((outcome) => outcome.status === "rejected");
      if (failed) throw failed.reason;
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: multiRunKey(multiRunId) });
    },
  });
}

export type ClusterAction = Extract<FindingActionKind, "accept" | "dismiss">;

/** The outcome of a cluster action for one original finding; `error` names a failure. */
export type ClusterActionResult =
  { findingId: string; ok: true } | { findingId: string; ok: false; error: string };

function errorText(reason: unknown): string {
  return reason instanceof Error ? reason.message : "Action failed";
}

/** Accept or dismiss every original finding of a cluster, one request each. Resolves with the
    outcome per finding even when some fail (AC-56), then re-reads the multi-run and the pull
    request's reviews so every mode shows the actual status of each original. */
export function useClusterAction(
  multiRunId: string | null | undefined,
  prId: string | null | undefined,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      findingIds,
      action,
    }: {
      findingIds: string[];
      action: ClusterAction;
    }): Promise<ClusterActionResult[]> => {
      const outcomes = await Promise.allSettled(
        findingIds.map((id) => api.post(`/findings/${id}/${action}`)),
      );
      return outcomes.map((outcome, i) => {
        const findingId = findingIds[i]!;
        return outcome.status === "fulfilled"
          ? { findingId, ok: true }
          : { findingId, ok: false, error: errorText(outcome.reason) };
      });
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: multiRunKey(multiRunId) });
      void qc.invalidateQueries({ queryKey: ["reviews", prId] });
    },
  });
}
