/* hooks/agents.ts — React Query hooks for the A2 Agents tab + Agent Editor. */
"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { skillStatsKey } from "./skills";
import { contextAttachmentKeys, projectContextLists } from "./project-context";
import type {
  Agent,
  AgentListItem,
  AgentSkillLink,
  ModelInfo,
  Provider,
  ReviewStrategy,
} from "@devdigest/shared";

export function useAgents() {
  return useQuery({
    queryKey: ["agents"],
    queryFn: () => api.get<AgentListItem[]>("/agents"),
  });
}

export function useAgent(id: string | null | undefined) {
  return useQuery({
    queryKey: ["agent", id],
    queryFn: () => api.get<Agent>(`/agents/${id}`),
    enabled: !!id,
  });
}

export interface CreateAgentInput {
  name: string;
  description?: string;
  provider: Provider;
  model: string;
  system_prompt: string;
  output_schema?: unknown;
  strategy?: ReviewStrategy;
  enabled?: boolean;
}

export function useCreateAgent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateAgentInput) => api.post<Agent>("/agents", input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["agents"] }),
  });
}

export interface UpdateAgentInput {
  id: string;
  patch: Partial<
    Pick<
      Agent,
      | "name"
      | "description"
      | "provider"
      | "model"
      | "system_prompt"
      | "output_schema"
      | "strategy"
      | "ci_fail_on"
      | "repo_intel"
      | "enabled"
    >
  >;
}

export function useUpdateAgent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: UpdateAgentInput) => api.put<Agent>(`/agents/${id}`, patch),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["agents"] });
      qc.setQueryData(["agent", data.id], data);
      qc.invalidateQueries({ queryKey: skillStatsKey });
    },
  });
}

export function useDeleteAgent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.del<{ ok: boolean }>(`/agents/${id}`),
    onSuccess: (_d, id) => {
      qc.invalidateQueries({ queryKey: ["agents"] });
      qc.removeQueries({ queryKey: ["agent", id] });
      qc.invalidateQueries({ queryKey: skillStatsKey });
      // "Used by N agents" no longer counts the deleted agent.
      qc.invalidateQueries(projectContextLists);
    },
  });
}

/** Dynamic model list for a provider (editor model picker). */
export function useProviderModels(provider: Provider | null | undefined) {
  return useQuery({
    queryKey: ["provider-models", provider],
    queryFn: () => api.get<ModelInfo[]>(`/providers/${provider}/models`),
    enabled: !!provider,
    staleTime: 5 * 60_000,
  });
}

const agentSkillsKey = (id: string) => ["agent-skills", id] as const;
export type AgentSkillSetting = Pick<AgentSkillLink, "skill_id" | "enabled">;

export function useAgentSkills(id: string) {
  return useQuery({
    queryKey: agentSkillsKey(id),
    queryFn: () => api.get<AgentSkillLink[]>(`/agents/${id}/skills`),
  });
}

export function useSaveAgentSkills(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (links: AgentSkillSetting[]) =>
      api.post<AgentSkillLink[]>(`/agents/${id}/skills`, { links }),
    onSuccess: async (links) => {
      await qc.cancelQueries({ queryKey: agentSkillsKey(id) });
      qc.setQueryData(agentSkillsKey(id), links);
      await Promise.all([
        qc.invalidateQueries({ queryKey: agentSkillsKey(id) }),
        qc.invalidateQueries({ queryKey: ["agents"] }),
        qc.invalidateQueries({ queryKey: skillStatsKey }),
        // The Context tab's inherited documents and "Used by N agents" follow
        // the enabled links.
        qc.invalidateQueries({ queryKey: contextAttachmentKeys.agent(id) }),
        qc.invalidateQueries(projectContextLists),
      ]);
    },
  });
}
