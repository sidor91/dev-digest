"use client";

import { RepoNotFound } from "@/components/repo-not-found";
import { useRepoNotFound } from "@/lib/repo-context";
import { ProjectContextPage } from "./ProjectContextPage";

/** Route entry: a stale `:repoId` shows the shared "no repo selected" state. */
export function RepositoryProjectContext({ repoId }: { repoId: string }) {
  if (useRepoNotFound(repoId)) return <RepoNotFound />;
  return <ProjectContextPage repoId={repoId} />;
}
