/* hooks/brief.ts — React Query hooks for a pull request's PR Brief.
     GET  /pulls/:id/brief → PrBriefState (stored brief, out_of_date, generating)
     POST /pulls/:id/brief → PrBriefState after the generation finishes
   The schema comes from the zod-only contract module: Next.js webpack cannot
   resolve the `.js` re-exports of the vendored `@devdigest/shared` index. */
"use client";

import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BriefErrorCode, PrBriefState } from "@devdigest/shared/contracts/brief";
import { api, ApiError } from "../api";

/** Query identity of a pull request's brief state, shared by the read and the generate mutation. */
export function briefKey(prId: string | null | undefined) {
  return ["brief", prId] as const;
}

/** Mutation identity of a pull request's generate request, so other components can see it running. */
export function briefGenerateKey(prId: string | null | undefined) {
  return ["brief", prId, "generate"] as const;
}

/** How often the state is re-read while the server reports a running generation
    (another tab's request, or a timed-out call still draining). */
export const BRIEF_POLL_MS = 2000;

/** Read the brief state of a pull request and validate it against the shared contract.
    Polls while `generating` is true and stops once it turns false. */
export function usePullBrief(prId: string | null | undefined) {
  return useQuery({
    queryKey: briefKey(prId),
    queryFn: async () => PrBriefState.parse(await api.get<unknown>(`/pulls/${prId}/brief`)),
    enabled: !!prId,
    refetchInterval: (query) => (query.state.data?.generating ? BRIEF_POLL_MS : false),
  });
}

/** Why a generate request failed, as the PR Brief block names it: a brief error code of the
    API envelope, `rate_limited` (429), `not_found` (404), or `unknown` for anything else,
    including an unreachable engine. */
export const BRIEF_FAILURE_CODES = [
  ...BriefErrorCode.options,
  "rate_limited",
  "not_found",
  "unknown",
] as const;
export type BriefFailureCode = (typeof BRIEF_FAILURE_CODES)[number];

/** Map a generate failure to the code its message is keyed on. The status decides 429 and 404,
    because the rate limiter answers with the generic `internal_error` code. */
export function briefFailureCode(error: unknown): BriefFailureCode {
  if (!(error instanceof ApiError)) return "unknown";
  if (error.status === 429) return "rate_limited";
  if (error.status === 404) return "not_found";
  const known = BriefErrorCode.safeParse(error.code);
  return known.success ? known.data : "unknown";
}

/** Generate a brief for the pull request's current head. The request waits for the result;
    on success the returned state replaces the cached one without a refetch. On failure the
    cached brief stays as it was and `errorCode` names the failure (null until one happens). */
export function useGeneratePullBrief(prId: string | null | undefined) {
  const qc = useQueryClient();
  const mutation = useMutation({
    mutationKey: briefGenerateKey(prId),
    mutationFn: async () => PrBriefState.parse(await api.post<unknown>(`/pulls/${prId}/brief`)),
    onSuccess: async (next) => {
      // A read started during the generation would answer with the old brief; drop it first.
      await qc.cancelQueries({ queryKey: briefKey(prId) });
      qc.setQueryData<PrBriefState>(briefKey(prId), next);
    },
    // The server keeps the stored brief on failure; re-reading picks up `generating` (a timed-out
    // call still draining, or another request's generation) so the retry waits for it. Not
    // awaited: the failure is reported at once, whether or not the re-read answers.
    onError: () => {
      void qc.invalidateQueries({ queryKey: briefKey(prId) });
    },
  });
  const errorCode = mutation.error ? briefFailureCode(mutation.error) : null;
  return { ...mutation, errorCode };
}

/** True while a brief generation for the pull request runs: the server reports one, or a generate
    request from any component on this page is still waiting for its answer. */
export function useBriefGenerating(prId: string | null | undefined): boolean {
  const serverGenerating = usePullBrief(prId).data?.generating ?? false;
  const requests = useIsMutating({ mutationKey: briefGenerateKey(prId), exact: true });
  return serverGenerating || requests > 0;
}
