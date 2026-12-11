/* hooks/project-context.ts — Project Context: the repository Markdown documents
   that agents and skills can attach. The page hooks read the server's scan of
   a repository's local copy; the API never writes to the local copy. */
"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  AgentContextAttachments,
  ContextAttachment,
  ContextAttachments,
  ProjectContextFile,
  ProjectContextList,
} from "@devdigest/shared";
import { api } from "../api";

/** Query keys; every key starts with the repository so a repo switch never reuses data. */
export const projectContextKeys = {
  all: (repoId: string) => ["project-context", repoId] as const,
  list: (repoId: string) => ["project-context", repoId, "list"] as const,
  document: (repoId: string, path: string) =>
    ["project-context", repoId, "document", path] as const,
};

/**
 * Filter matching the document list of every repository. "Used by" counts
 * change whenever attachments, skill links or skills change.
 */
export const projectContextLists = {
  queryKey: ["project-context"],
  predicate: ({ queryKey }: { queryKey: readonly unknown[] }) => queryKey[2] === "list",
};

const base = (repoId: string) => `/repos/${encodeURIComponent(repoId)}/context`;

/** Document list of a repository (`GET /repos/:id/context`). */
export function useProjectContext(repoId: string | null | undefined) {
  return useQuery({
    queryKey: projectContextKeys.list(repoId ?? ""),
    queryFn: () => api.get<ProjectContextList>(base(repoId!)),
    enabled: !!repoId,
  });
}

/** Rescan the repository's local copy (`POST /repos/:id/context/refresh`). */
export function useRefreshProjectContext(repoId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<ProjectContextList>(`${base(repoId)}/refresh`),
    onSuccess: (list) => {
      qc.setQueryData(projectContextKeys.list(repoId), list);
      // Document contents and token counts may have changed with the rescan.
      return qc.invalidateQueries({
        queryKey: [...projectContextKeys.all(repoId), "document"],
      });
    },
  });
}

/** One document's text for preview (`GET /repos/:id/context/document?path=`). */
export function useProjectContextDocument(
  repoId: string | null | undefined,
  path: string | null | undefined,
) {
  return useQuery({
    queryKey: projectContextKeys.document(repoId ?? "", path ?? ""),
    queryFn: () =>
      api.get<ProjectContextFile>(`${base(repoId!)}/document?path=${encodeURIComponent(path!)}`),
    enabled: !!repoId && !!path,
  });
}

/** Query keys of the stored attachments of agents and skills. */
export const contextAttachmentKeys = {
  all: ["context-attachments"] as const,
  agents: ["context-attachments", "agent"] as const,
  agent: (agentId: string) => ["context-attachments", "agent", agentId] as const,
  skill: (skillId: string) => ["context-attachments", "skill", skillId] as const,
};

/** A skill's ordered attachments across all repositories (`GET /skills/:id/context`). */
export function useSkillContext(skillId: string) {
  return useQuery({
    queryKey: contextAttachmentKeys.skill(skillId),
    queryFn: () => api.get<ContextAttachments>(`/skills/${encodeURIComponent(skillId)}/context`),
  });
}

/**
 * Replace a skill's attachments with the full ordered list (`PUT /skills/:id/context`).
 * The response becomes the cached list. "Used by" counts and agents' inherited
 * documents depend on it, so those reads refetch.
 */
export function useSaveSkillContext(skillId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (attachments: ContextAttachment[]) =>
      api.put<ContextAttachments>(`/skills/${encodeURIComponent(skillId)}/context`, {
        attachments,
      }),
    onSuccess: async (saved) => {
      await qc.cancelQueries({ queryKey: contextAttachmentKeys.skill(skillId) });
      qc.setQueryData(contextAttachmentKeys.skill(skillId), saved);
      void qc.invalidateQueries({ queryKey: contextAttachmentKeys.agents });
      void qc.invalidateQueries(projectContextLists);
    },
  });
}

/**
 * An agent's own ordered attachments across all repositories, plus the documents
 * it inherits from enabled links to enabled skills (`GET /agents/:id/context`).
 */
export function useAgentContext(agentId: string) {
  return useQuery({
    queryKey: contextAttachmentKeys.agent(agentId),
    queryFn: () =>
      api.get<AgentContextAttachments>(`/agents/${encodeURIComponent(agentId)}/context`),
  });
}

/**
 * Replace an agent's own attachments with the full ordered list (`PUT /agents/:id/context`).
 * The response, with the inherited documents, becomes the cached read; "Used by"
 * counts depend on it, so the document lists refetch.
 */
export function useSaveAgentContext(agentId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (attachments: ContextAttachment[]) =>
      api.put<AgentContextAttachments>(`/agents/${encodeURIComponent(agentId)}/context`, {
        attachments,
      }),
    onSuccess: async (saved) => {
      await qc.cancelQueries({ queryKey: contextAttachmentKeys.agent(agentId) });
      qc.setQueryData(contextAttachmentKeys.agent(agentId), saved);
      void qc.invalidateQueries(projectContextLists);
    },
  });
}
