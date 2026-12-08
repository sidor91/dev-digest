"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Skill, SkillStats, SkillSummary, SkillVersion } from "@devdigest/shared";
import { api } from "../api";
import { contextAttachmentKeys, projectContextLists } from "./project-context";

export type SkillFields = Pick<Skill, "name" | "description" | "type" | "body">;
type EditableSkill = SkillFields & Pick<Skill, "enabled">;
type CreateSkillInput = SkillFields & { source: "manual" | "imported_file" };

const catalogKey = ["skills"] as const;
const versionsKey = (id: string) => ["skill-versions", id] as const;
export const skillStatsKey = ["skill-stats"] as const;

export function useSkills() {
  return useQuery({ queryKey: catalogKey, queryFn: () => api.get<Skill[]>("/skills") });
}

export function useSkillSummaries(enabled: boolean) {
  return useQuery({
    queryKey: [...skillStatsKey, "catalog"],
    queryFn: () => api.get<SkillSummary[]>("/skills/summaries"),
    enabled,
  });
}

export function useCreateSkill() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateSkillInput) => api.post<Skill>("/skills", input),
    onSuccess: async (skill) => {
      await qc.cancelQueries({ queryKey: catalogKey });
      qc.setQueryData<Skill[]>(catalogKey, (current) => current && [...current, skill]);
      await Promise.all([
        qc.invalidateQueries({ queryKey: catalogKey }),
        qc.invalidateQueries({ queryKey: skillStatsKey }),
      ]);
    },
  });
}

export function useUpdateSkill() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Partial<EditableSkill> }) =>
      api.patch<Skill>(`/skills/${id}`, patch),
    onSuccess: async (skill, { patch }) => {
      await qc.cancelQueries({ queryKey: catalogKey });
      qc.setQueryData<Skill[]>(catalogKey, (current) =>
        current?.map((entry) => (entry.id === skill.id ? skill : entry)),
      );
      await Promise.all([
        qc.invalidateQueries({ queryKey: catalogKey }),
        qc.invalidateQueries({ queryKey: versionsKey(skill.id) }),
        qc.invalidateQueries({ queryKey: skillStatsKey }),
        // Agents' inherited documents name the skill and follow its enabled flag.
        qc.invalidateQueries({ queryKey: contextAttachmentKeys.agents }),
        ...(patch.enabled !== undefined
          ? [
              qc.invalidateQueries({ queryKey: ["agents"] }),
              qc.invalidateQueries(projectContextLists),
            ]
          : []),
      ]);
    },
  });
}

export function useDeleteSkill() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.del<{ ok: boolean }>(`/skills/${id}`),
    onSuccess: async (_, id) => {
      await qc.cancelQueries({ queryKey: catalogKey });
      qc.setQueryData<Skill[]>(catalogKey, (current) =>
        current?.filter((entry) => entry.id !== id),
      );
      await Promise.all([
        qc.invalidateQueries({ queryKey: catalogKey }),
        qc.invalidateQueries({ queryKey: ["agent-skills"] }),
        qc.invalidateQueries({ queryKey: ["agents"] }),
        qc.invalidateQueries({ queryKey: skillStatsKey }),
        qc.invalidateQueries({ queryKey: contextAttachmentKeys.agents }),
        qc.invalidateQueries(projectContextLists),
      ]);
    },
  });
}

export function useSkillVersions(id: string) {
  return useQuery({
    queryKey: versionsKey(id),
    queryFn: () => api.get<SkillVersion[]>(`/skills/${id}/versions`),
  });
}

export function useRestoreSkillVersion(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (version: number) => api.post<Skill>(`/skills/${id}/versions/${version}/restore`),
    onSuccess: async (skill) => {
      await qc.cancelQueries({ queryKey: catalogKey });
      qc.setQueryData<Skill[]>(catalogKey, (current) =>
        current?.map((entry) => (entry.id === skill.id ? skill : entry)),
      );
      await Promise.all([
        qc.invalidateQueries({ queryKey: catalogKey }),
        qc.invalidateQueries({ queryKey: versionsKey(id) }),
      ]);
    },
  });
}

export function useSkillStats(id: string) {
  return useQuery({
    queryKey: [...skillStatsKey, id],
    queryFn: () => api.get<SkillStats>(`/skills/${id}/stats`),
    staleTime: 0,
  });
}
