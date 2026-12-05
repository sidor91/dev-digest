/* hooks/blast.ts — React Query hooks for a PR's blast radius.
   The schema comes from the zod-only contract module: Next.js webpack cannot
   resolve the `.js` re-exports of the vendored `@devdigest/shared` index. */
"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { BlastRadius } from "@devdigest/shared/contracts/brief";
import { api } from "../api";
import { useRepoIntelStatus, useResyncRepoIntel } from "./repo-intel";

/** Read the blast radius of a PR and validate it against the shared contract. */
export function usePullBlast(prId: string | null | undefined) {
  return useQuery({
    queryKey: ["blast", prId],
    queryFn: async () => BlastRadius.parse(await api.get<unknown>(`/pulls/${prId}/blast`)),
    enabled: !!prId,
  });
}

/** The index state seen when the user asked for a resync; its presence means the card is polling. */
interface ResyncWatch {
  /** `updatedAt` of the index state at click time, or null if none had loaded yet. */
  updatedAt: string | null;
}

export interface BlastResync {
  /** Queue a reindex of the repository and watch its index state until it advances. */
  start(): void;
  /** True while the resync request is in flight or the index state is being polled. */
  isWorking: boolean;
}

/** Resync the repository behind a degraded blast radius and poll its index state.
    The index state is observed from mount so a click has a baseline to compare against.
    Polling starts only after the POST succeeds; a failed POST leaves the action usable again. */
export function useBlastResync(repoId: string): BlastResync {
  const [watch, setWatch] = useState<ResyncWatch | null>(null);
  const indexState = useRepoIntelStatus(repoId, watch !== null);
  const resync = useResyncRepoIntel(repoId);

  function start() {
    const seen: ResyncWatch = { updatedAt: indexState.data?.updatedAt ?? null };
    resync.mutate(undefined, { onSuccess: () => setWatch(seen) });
  }

  return { start, isWorking: resync.isPending || watch !== null };
}
