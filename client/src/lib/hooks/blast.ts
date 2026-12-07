/* hooks/blast.ts — React Query hooks for a PR's blast radius.
   The schema comes from the zod-only contract module: Next.js webpack cannot
   resolve the `.js` re-exports of the vendored `@devdigest/shared` index. */
"use client";

import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BlastRadius } from "@devdigest/shared/contracts/brief";
import { api } from "../api";
import { useRepoIntelStatus, useResyncRepoIntel } from "./repo-intel";

/** Query identity of a PR's blast radius, shared by the read and the post-resync refresh. */
function blastQueryKey(prId: string | null | undefined) {
  return ["blast", prId] as const;
}

/** Read the blast radius of a PR and validate it against the shared contract. */
export function usePullBlast(prId: string | null | undefined) {
  return useQuery({
    queryKey: blastQueryKey(prId),
    queryFn: async () => BlastRadius.parse(await api.get<unknown>(`/pulls/${prId}/blast`)),
    enabled: !!prId,
  });
}

/** The index state seen when the user asked for a resync; its presence means the card is polling. */
interface ResyncWatch {
  /** `updatedAt` of the index state to compare polls against; null until a first index state is observed. */
  updatedAt: string | null;
}

/** How long the card polls the index state after a resync before it stops waiting for the reindex. */
export const BLAST_RESYNC_TIMEOUT_MS = 120_000;

export interface BlastResync {
  /** Queue a reindex of the repository and watch its index state until it advances. */
  start(): void;
  /** True while the resync request is in flight or the index state is being polled. */
  isWorking: boolean;
  /** True when the last resync stopped polling because the index state did not advance in time; a new start clears it. */
  timedOut: boolean;
}

/** Resync the repository behind a degraded blast radius, poll its index state, and refresh the map when it advances.
    The index state is observed from mount so a click has a baseline to compare against.
    Polling starts only after the POST succeeds; a failed POST leaves the action usable again.
    When no index state had loaded at click time, the first polled value becomes the baseline,
    so only a later change counts as the reindex finishing.
    Once `updatedAt` moves past the baseline, polling stops and the PR's blast radius is refetched;
    a refreshed map that is still degraded keeps the marker with its action usable again.
    If it has not moved within `BLAST_RESYNC_TIMEOUT_MS` of polling starting, polling stops,
    the action is usable again and `timedOut` reports that the reindex had not finished. */
export function useBlastResync(repoId: string, prId: string | null): BlastResync {
  const queryClient = useQueryClient();
  const [watch, setWatch] = useState<ResyncWatch | null>(null);
  const [timedOut, setTimedOut] = useState(false);
  const polling = watch !== null;
  const indexState = useRepoIntelStatus(repoId, polling);
  const resync = useResyncRepoIntel(repoId);
  const observedUpdatedAt = indexState.data?.updatedAt;

  // Polled server data, not a user event, signals completion; sync the blast cache with it.
  useEffect(() => {
    if (watch === null || observedUpdatedAt === undefined) return;
    if (watch.updatedAt === null) {
      setWatch({ updatedAt: observedUpdatedAt });
      return;
    }
    if (observedUpdatedAt === watch.updatedAt) return;
    setWatch(null);
    void queryClient.invalidateQueries({ queryKey: blastQueryKey(prId) });
  }, [watch, observedUpdatedAt, prId, queryClient]);

  // Bound the wait with a timer that runs while polling; keyed on `polling`, not `watch`,
  // so adopting the first polled baseline does not restart the clock.
  useEffect(() => {
    if (!polling) return;
    const timer = setTimeout(() => {
      setWatch(null);
      setTimedOut(true);
    }, BLAST_RESYNC_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [polling]);

  function start() {
    setTimedOut(false);
    const seen: ResyncWatch = { updatedAt: indexState.data?.updatedAt ?? null };
    resync.mutate(undefined, { onSuccess: () => setWatch(seen) });
  }

  return { start, isWorking: resync.isPending || polling, timedOut };
}
