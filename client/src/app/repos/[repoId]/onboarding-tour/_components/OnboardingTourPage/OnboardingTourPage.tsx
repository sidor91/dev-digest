"use client";

import { useTranslations } from "next-intl";
import { Button } from "@devdigest/ui";
import { AppShell } from "@/components/app-shell";
import { RepoNotFound } from "@/components/repo-not-found";
import { useOnboardingTour } from "@/lib/hooks/onboarding-tour";
import { useActiveRepo, useRepoNotFound } from "@/lib/repo-context";
import styles from "./OnboardingTourPage.module.css";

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
      {notFound ? <RepoNotFound /> : repo ? <TourBody repoId={repoId} repoName={repo.name} /> : null}
    </AppShell>
  );
}

function TourBody({ repoId, repoName }: { repoId: string; repoName: string }) {
  const t = useTranslations("onboarding.page");
  const tour = useOnboardingTour(repoId);
  const title = t("title", { name: repoName });

  return (
    <section className={styles.page} aria-label={title}>
      <header className={styles.header}>
        <h1>{title}</h1>
      </header>
      {tour.isPending && <p className={styles.muted} role="status">{t("loading")}</p>}
      {tour.isError && (
        <div className={styles.error} role="alert">
          {t("loadError")}{" "}
          <Button type="button" size="sm" onClick={() => tour.refetch()}>{t("retry")}</Button>
        </div>
      )}
    </section>
  );
}
