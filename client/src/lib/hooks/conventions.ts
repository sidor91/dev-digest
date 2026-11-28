"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ConventionCandidate, Skill } from "@devdigest/shared";
import { api, ApiError } from "../api";

type ConventionPatch = Partial<Pick<ConventionCandidate, "rule" | "status">>;
type SkillDraft = Pick<Skill, "name" | "description" | "body"> & { candidate_ids: string[] };

const key = (repoId: string) => ["conventions", repoId] as const;
const path = (repoId: string) => `/repos/${repoId}/conventions`;

export function useConventions(repoId: string) {
  return useQuery({
    queryKey: key(repoId),
    queryFn: () => api.get<ConventionCandidate[]>(path(repoId)),
  });
}

export function useScanConventions(repoId: string) {
  const query = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<ConventionCandidate[]>(`${path(repoId)}/scan`),
    onSuccess: () => query.invalidateQueries({ queryKey: key(repoId) }),
  });
}

export function useUpdateConvention(repoId: string, candidateId: string) {
  const query = useQueryClient();
  return useMutation({
    mutationFn: (patch: ConventionPatch) =>
      api.patch<ConventionCandidate>(`${path(repoId)}/${candidateId}`, patch),
    onSuccess: () => query.invalidateQueries({ queryKey: key(repoId) }),
  });
}

export function useCreateConventionSkill(repoId: string) {
  const query = useQueryClient();
  return useMutation({
    mutationFn: (draft: SkillDraft) => api.post<Skill>(`${path(repoId)}/skills`, draft),
    onSuccess: () => query.invalidateQueries({ queryKey: ["skills"] }),
    onError: (error) => {
      if (error instanceof ApiError && error.code === "conventions_changed") {
        return query.invalidateQueries({ queryKey: key(repoId) });
      }
    },
  });
}
