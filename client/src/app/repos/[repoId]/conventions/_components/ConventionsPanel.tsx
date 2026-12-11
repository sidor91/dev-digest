"use client";

import { useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Button, EmptyState, Skeleton } from "@devdigest/ui";
import type { Repo, Skill } from "@devdigest/shared";
import { RepoNotFound } from "@/components/repo-not-found";
import { ApiError } from "@/lib/api";
import { useConventions, useScanConventions } from "@/lib/hooks/conventions";
import { useActiveRepo, useRepoNotFound } from "@/lib/repo-context";
import { ConventionCard } from "./ConventionCard";
import { ConventionSkillDialog } from "./ConventionSkillDialog";
import styles from "./conventions.module.css";

type Repository = Pick<Repo, "name" | "owner" | "clone_path">;

export function RepositoryConventions({ repoId }: { repoId: string }) {
  const { activeRepo } = useActiveRepo();
  if (useRepoNotFound(repoId)) return <RepoNotFound />;
  return <ConventionsPanel repoId={repoId} repo={activeRepo} />;
}

export function ConventionsPanel({ repoId, repo }: { repoId: string; repo: Repository | null }) {
  const t = useTranslations("conventions.page");
  const conventions = useConventions(repoId);
  const scan = useScanConventions(repoId);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [created, setCreated] = useState<Skill>();
  const candidates = conventions.data ?? [];
  const accepted = candidates.filter(({ status }) => status === "accepted");
  const scanError = scan.error instanceof ApiError ? scan.error.code : undefined;
  const hasLoaded = conventions.data !== undefined;
  const demoWithoutCheckout =
    repo?.owner === "acme" && repo.name === "payments-api" && repo.clone_path === null;
  const runScan = () => scan.mutate();

  return (
    <section className={styles.page} aria-label={t("crumbConventions")}>
      <header className={styles.header}>
        <div>
          <h1>
            {t.rich("heading", {
              name: repo?.name ?? t("repoFallback"),
              repo: (name) => <span className="mono">{name}</span>,
            })}
          </h1>
          {!demoWithoutCheckout && (
            <p>
              {candidates.length > 0
                ? t("candidateCount", { count: candidates.length })
                : t("subtitle")}
            </p>
          )}
        </div>
        {!demoWithoutCheckout && candidates.length > 0 && (
          <Button
            type="button"
            size="sm"
            icon="RefreshCw"
            onClick={runScan}
            loading={scan.isPending}
          >
            {scan.isPending ? t("scanning") : t("rescan")}
          </Button>
        )}
      </header>
      {demoWithoutCheckout ? (
        <EmptyState
          icon="ListChecks"
          title={t("demoNoCheckout.title")}
          body={t("demoNoCheckout.body")}
        />
      ) : (
        <>
          {!hasLoaded && conventions.isPending && <Skeleton height={120} />}
          {!hasLoaded && conventions.isError && (
            <div className={styles.error} role="alert">
              {t("loadError")}{" "}
              <Button type="button" size="sm" onClick={() => conventions.refetch()}>
                {t("retry")}
              </Button>
            </div>
          )}
          {scan.isError && (
            <div className={styles.error} role="alert">
              <strong>{t("extractionFailed")}</strong>
              <span>
                {scanError === "checkout_unavailable"
                  ? t("checkoutUnavailable")
                  : t("extractionFailedBody")}
              </span>
              <Button type="button" size="sm" onClick={runScan}>
                {t("retry")}
              </Button>
            </div>
          )}
          {hasLoaded && candidates.length === 0 && !scan.isError && (
            <EmptyState
              icon="ListChecks"
              title={scan.isSuccess ? t("empty.noMatches") : t("empty.title")}
              body={scan.isSuccess ? t("empty.noMatchesBody") : t("empty.body")}
              cta={scan.isPending ? t("scanning") : scan.isSuccess ? t("rescan") : t("empty.cta")}
              onCta={runScan}
              ctaLoading={scan.isPending}
            />
          )}
        </>
      )}
      {candidates.length > 0 && (
        <>
          <div className={styles.toolbar}>
            <span role="status">{t("acceptedCount", { count: accepted.length })}</span>
            <Button
              type="button"
              kind="primary"
              className={styles.primary}
              size="sm"
              icon="Sparkles"
              disabled={!accepted.length}
              onClick={() => setDialogOpen(true)}
            >
              {t("createSkill")}
            </Button>
          </div>
          {created && (
            <p className={styles.success} role="status">
              {t("skillCreated", { name: created.name })}{" "}
              <Link href={`/skills?skill=${encodeURIComponent(created.id)}`}>{t("viewSkill")}</Link>
            </p>
          )}
          <div className={styles.list}>
            {candidates.map((candidate) => (
              <ConventionCard
                key={candidate.id}
                candidate={candidate}
                repo={repo}
                repoId={repoId}
              />
            ))}
          </div>
        </>
      )}
      {dialogOpen && (
        <ConventionSkillDialog
          repoId={repoId}
          onClose={() => setDialogOpen(false)}
          onCreated={(skill) => {
            setCreated(skill);
            setDialogOpen(false);
          }}
        />
      )}
    </section>
  );
}
