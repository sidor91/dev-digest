/* hooks/ci.ts — React Query hooks for Export to CI.
     GET  /agents/:id/ci                          → AgentCiOverview (stored data only)
     POST /agents/:id/ci/collect, /ci/runs/collect → CiCollectResult (pull results from GitHub)
     GET  /ci/runs                                → CiRun[], newest first
     POST /agents/:id/ci/preview                  → CiPreview
     POST /agents/:id/ci/export                   → CiExport (open_pr, with an SSE log) or a zip (files)
   Types only from the contract: the runtime schemas are not imported here. */
"use client";

import React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  AgentCiOverview,
  CiCollectResult,
  CiExport,
  CiExportInputBody,
  CiPreview,
  CiPreviewInputBody,
  CiRun,
  RunEvent,
} from "@devdigest/shared";
import { api, apiDownload, API_BASE } from "../api";

const AGENT_CI_ROOT_KEY = ["agent-ci"] as const;

/** Query identity of an agent's CI overview (the CI tab). */
export function agentCiKey(agentId: string | null | undefined) {
  return [...AGENT_CI_ROOT_KEY, agentId] as const;
}

/** The agent's CI tab data: eligibility, installations and the newest runs. Reads stored data;
    results are pulled from GitHub by the collect mutations. */
export function useAgentCi(agentId: string | null | undefined) {
  return useQuery({
    queryKey: agentCiKey(agentId),
    queryFn: () => api.get<AgentCiOverview>(`/agents/${agentId}/ci`),
    enabled: !!agentId,
  });
}

/** Query identity of the CI Runs list. */
export const CI_RUNS_KEY = ["ci-runs"] as const;

/** Every collected CI run of the workspace, newest first. */
export function useCiRuns() {
  return useQuery({
    queryKey: CI_RUNS_KEY,
    queryFn: () => api.get<CiRun[]>("/ci/runs"),
  });
}

/** Mutation identity of a collect request: one agent's, or `"all"` for the CI Runs page. Other
    components read it with `useIsMutating({ mutationKey, exact: true })` to see a request that
    another component started (client INSIGHTS 2026-12-08). */
export function ciCollectKey(scope: string | null | undefined) {
  return ["ci-collect", scope] as const;
}

/** Pull the results of one agent's installations from GitHub. When it succeeds, the agent's
    overview and the runs list are re-read; the invalidation is started, not awaited, so the
    mutation settles at once (client INSIGHTS 2026-12-08). */
export function useCollectAgentCi(agentId: string | null | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: ciCollectKey(agentId),
    mutationFn: () => api.post<CiCollectResult>(`/agents/${agentId}/ci/collect`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: agentCiKey(agentId) });
      void qc.invalidateQueries({ queryKey: CI_RUNS_KEY });
    },
  });
}

/** Pull the results of every installation in the workspace (the CI Runs page). The runs list and
    every agent's CI overview are re-read, without waiting for the reads. */
export function useCollectCiRuns() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: ciCollectKey("all"),
    mutationFn: () => api.post<CiCollectResult>("/ci/runs/collect"),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: CI_RUNS_KEY });
      void qc.invalidateQueries({ queryKey: AGENT_CI_ROOT_KEY });
    },
  });
}

/** Generate the files an export would install for the chosen repository and options, without
    changing anything. A refusal reaches the caller as an ApiError (`agent_not_eligible`, ...). */
export function useCiPreview(agentId: string | null | undefined) {
  return useMutation({
    mutationFn: (choices: CiPreviewInputBody) =>
      api.post<CiPreview>(`/agents/${agentId}/ci/preview`, choices),
  });
}

/** What the install steps send; the hook adds the action and the operation id itself. */
export type CiExportChoices = Omit<CiExportInputBody, "action" | "operation_id">;

/** The kinds of progress events the server publishes on the export stream. */
const PROGRESS_EVENT_KINDS = ["info", "tool", "result", "error"] as const;

/** Install the files by opening a pull request. The progress stream for a fresh operation id is
    opened before the POST, so no step is missed, and its `RunEvent`s are collected in `events` for
    the live log (the pattern of `useGeneratePullIntent`). On success the agent's overview is
    re-read. A refusal reaches the caller as an ApiError that keeps `code` and `details`
    (`workflow_rules`, `workflow_scope_required`, `replace_not_confirmed`, ...). */
export function useCiExport(agentId: string | null | undefined) {
  const qc = useQueryClient();
  const [events, setEvents] = React.useState<RunEvent[]>([]);
  const source = React.useRef<EventSource | null>(null);
  React.useEffect(() => () => source.current?.close(), []);
  const mutation = useMutation({
    mutationFn: (choices: CiExportChoices) => {
      const operationId = crypto.randomUUID();
      source.current?.close();
      setEvents([]);
      const stream = new EventSource(
        `${API_BASE}/agents/${agentId}/ci/export/events/${operationId}`,
      );
      source.current = stream;
      for (const kind of PROGRESS_EVENT_KINDS) {
        stream.addEventListener(kind, (event) => {
          let parsed: RunEvent;
          try {
            parsed = JSON.parse((event as MessageEvent).data) as RunEvent;
          } catch {
            return; // ignore malformed events; parse here, not inside the state updater
          }
          setEvents((current) => [...current, parsed]);
        });
      }
      // The server ends the stream when the install is over; do not let EventSource reconnect.
      stream.onerror = () => {
        stream.close();
        if (source.current === stream) source.current = null;
      };
      return api.post<CiExport>(`/agents/${agentId}/ci/export`, {
        ...choices,
        action: "open_pr",
        operation_id: operationId,
      });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: agentCiKey(agentId) });
    },
  });
  return { ...mutation, events };
}

/** Name of the zip the browser saves (the server names the attachment the same). */
export const CI_ZIP_FILENAME = "devdigest-ci.zip";

/** Hand a blob to the browser as a file download, through a short-lived object URL. */
function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

/** Install by download: request the files as a zip, save it in the browser, then re-read the
    agent's overview. A refusal (for example `workflow_rules`) reaches the caller as an ApiError
    and nothing is saved. */
export function useDownloadCiZip(agentId: string | null | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (choices: CiExportChoices) => {
      const blob = await apiDownload(`/agents/${agentId}/ci/export`, {
        ...choices,
        action: "files",
      });
      saveBlob(blob, CI_ZIP_FILENAME);
      return blob;
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: agentCiKey(agentId) });
    },
  });
}
