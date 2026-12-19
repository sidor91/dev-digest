/* /ci-runs — CI Runs: reviews the agents executed inside CI, pulled from GitHub Actions.
   Collects on open and on Refresh (AC-35); the stored list stays visible while it runs (AC-49). */
"use client";

import React from "react";
import Link from "next/link";
import { useIsMutating } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Button, EmptyState, ErrorState, Skeleton } from "@devdigest/ui";
import { AppShell } from "@/components/app-shell";
import { CollectionErrors } from "@/components/ci";
import { newestFirst } from "@/lib/ci-runs";
import { ciCollectKey, useCiRuns, useCollectCiRuns } from "@/lib/hooks/ci";
import { RunsTable } from "./RunsTable";
import { s } from "./styles";

export function CiRunsPage() {
  const t = useTranslations("ci.runs");
  const crumb = useTranslations("ci.page")("crumb");
  const runs = useCiRuns();
  const collect = useCollectCiRuns();
  // Read through the mutation key, so a collection started before a remount still shows.
  const collecting = useIsMutating({ mutationKey: ciCollectKey("all"), exact: true }) > 0;

  const collectOnOpen = React.useRef(false);
  React.useEffect(() => {
    if (collectOnOpen.current) return;
    collectOnOpen.current = true;
    collect.mutate();
  }, [collect]);

  const sorted = newestFirst(runs.data ?? []);
  const empty = runs.isSuccess && sorted.length === 0;

  return (
    <AppShell crumb={[{ label: crumb }]}>
      <div style={s.page}>
        <div style={s.header}>
          <div style={s.headerText}>
            <h1 style={s.h1}>{t("title")}</h1>
            <p style={s.subtitle}>{t("subtitle")}</p>
          </div>
          <Button
            kind="secondary"
            size="sm"
            icon="RefreshCw"
            loading={collecting}
            disabled={collecting}
            onClick={() => collect.mutate()}
          >
            {collecting ? t("refreshing") : t("refresh")}
          </Button>
        </div>

        <CollectionErrors errors={collect.data?.errors ?? []} />

        {runs.isLoading && (
          <div style={s.skeletons}>
            <Skeleton height={44} />
            <Skeleton height={44} />
            <Skeleton height={44} />
          </div>
        )}
        {runs.isError && <ErrorState body={t("loadError")} onRetry={() => runs.refetch()} />}
        {empty && (
          <EmptyState
            icon="Workflow"
            title={t("emptyTitle")}
            body={
              <>
                {t("emptyBody")} <Link href="/agents">{t("emptyLink")}</Link>
              </>
            }
          />
        )}
        {sorted.length > 0 && <RunsTable runs={sorted} />}
      </div>
    </AppShell>
  );
}
