/* hooks/onboarding-tour.ts — React Query hooks for a repository's onboarding tour.
     GET  /repos/:id/onboarding-tour           → OnboardingTourState
     POST /repos/:id/onboarding-tour/generate  → 202 OnboardingGenerateAccepted
   Types come from the vendored contract, type-only: the runtime schema is not needed here. */
"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { OnboardingGenerateAccepted, OnboardingTourState } from "@devdigest/shared";
import { api } from "../api";

export function onboardingTourKey(repoId: string | null | undefined) {
  return ["onboarding-tour", repoId] as const;
}

/** How often the state is re-read while a generation runs, so the new tour shows without a reload. */
export const ONBOARDING_POLL_MS = 1500;

/** Read the tour state; polls while `generation.status` is `running` and stops on any other status. */
export function useOnboardingTour(repoId: string | null | undefined) {
  return useQuery({
    queryKey: onboardingTourKey(repoId),
    queryFn: () => api.get<OnboardingTourState>(`/repos/${repoId}/onboarding-tour`),
    enabled: !!repoId,
    refetchInterval: (query) =>
      query.state.data?.generation.status === "running" ? ONBOARDING_POLL_MS : false,
  });
}

/** Start a generation. The 202 body goes straight into the cached state so the page shows "running"
    at once (and starts polling); the invalidation then reads the server's own view. */
export function useGenerateOnboardingTour(repoId: string | null | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api.post<OnboardingGenerateAccepted>(`/repos/${repoId}/onboarding-tour/generate`),
    onSuccess: ({ generation }) => {
      qc.setQueryData<OnboardingTourState>(onboardingTourKey(repoId), (state) =>
        state ? { ...state, generation } : state,
      );
      qc.invalidateQueries({ queryKey: onboardingTourKey(repoId) });
    },
  });
}
