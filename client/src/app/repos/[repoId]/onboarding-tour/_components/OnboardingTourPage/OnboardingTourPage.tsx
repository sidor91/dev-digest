"use client";

import { useTranslations } from "next-intl";
import { AppShell } from "@/components/app-shell";
import { RepoNotFound } from "@/components/repo-not-found";
import { useActiveRepo, useRepoNotFound } from "@/lib/repo-context";
import { TourBody } from "./TourBody";

/**
 * Route entry for `/repos/:repoId/onboarding-tour`. A stale `:repoId` shows the shared
 * "no repo selected" state and reads no tour. The shell carries the breadcrumb; the page
 * body (header, status, sections) hangs off the tour state read here.
 */
export function OnboardingTourPage({ repoId }: { repoId: string }) {
  const t = useTranslations("onboarding.page");
  const { repos } = useActiveRepo();
  const notFound = useRepoNotFound(repoId);
  const repo = repos.find((r) => r.id === repoId);
  const crumb = [...(repo ? [{ label: repo.full_name }] : []), { label: t("crumb") }];

  return (
    <AppShell crumb={crumb}>
      {notFound ? (
        <RepoNotFound />
      ) : repo ? (
        <TourBody repoId={repoId} repoName={repo.name} repoFullName={repo.full_name} />
      ) : null}
    </AppShell>
  );
}
