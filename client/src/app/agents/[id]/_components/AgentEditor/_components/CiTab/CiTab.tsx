/* CI tab of the agent page: where the agent runs in CI, the results collected from GitHub, and the
   way in to the Export wizard. Opening the tab collects this agent's results (AC-35); the overview
   is read from the stored data and refreshes when the collection settles. */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { EmptyState, ErrorState, Skeleton } from "@devdigest/ui";
import type { Agent } from "@devdigest/shared";
import { CollectionErrors } from "@/app/ci-runs/_components/CiRunsPage/CollectionErrors";
import { useAgentCi, useCollectAgentCi } from "@/lib/hooks/ci";
import { ExportWizard } from "./_components/ExportWizard/ExportWizard";
import { CiHeader } from "./CiHeader";
import { FailOnControl } from "./FailOnControl";
import { InstallationsList } from "./InstallationsList";
import { RecentRuns } from "./RecentRuns";
import { activeRepoCount, isCiEligible } from "./helpers";
import { s } from "./styles";

export function CiTab({ agent }: { agent: Agent }) {
  const t = useTranslations("ci.ciTab");
  const overview = useAgentCi(agent.id);
  const collect = useCollectAgentCi(agent.id);

  const collectOnOpen = React.useRef(false);
  React.useEffect(() => {
    if (collectOnOpen.current) return;
    collectOnOpen.current = true;
    collect.mutate();
  }, [collect]);

  // The open wizard: the repository chosen first ("Update CI config"), or none for "Add to CI".
  const [wizard, setWizard] = React.useState<{ repoId?: string } | null>(null);

  const eligible = isCiEligible(agent.provider);
  const installations = overview.data?.installations ?? [];
  const activeCount = installations.length > 0 ? activeRepoCount(installations) : null;
  const notDeployed = overview.isSuccess && installations.length === 0;

  return (
    <div style={s.wrap}>
      <CiHeader eligible={eligible} activeCount={activeCount} onAdd={() => setWizard({})} />
      <CollectionErrors errors={collect.data?.errors ?? []} />
      <FailOnControl agent={agent} />
      {overview.isLoading && (
        <div style={s.skeletons}>
          <Skeleton height={48} />
          <Skeleton height={48} />
        </div>
      )}
      {overview.isError && <ErrorState body={t("loadError")} onRetry={() => overview.refetch()} />}
      {installations.length > 0 && (
        <InstallationsList
          installations={installations}
          canAdd={eligible}
          onAdd={() => setWizard({})}
          onUpdate={(repoId) => setWizard({ repoId })}
        />
      )}
      <RecentRuns runs={overview.data?.runs ?? []} />
      {notDeployed && <EmptyState icon="Workflow" title={t("emptyTitle")} body={t("emptyBody")} />}
      {wizard && (
        <ExportWizard
          agentId={agent.id}
          agentName={agent.name}
          initialRepoId={wizard.repoId}
          onClose={() => setWizard(null)}
        />
      )}
    </div>
  );
}
