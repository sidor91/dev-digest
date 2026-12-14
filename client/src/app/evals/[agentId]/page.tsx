/* Route: /evals/[agentId]?days=7|30|90, an agent's eval dashboard (EP AC-61). Thin route entry:
   it reads the agent and the period from the URL; the view lives in
   ../_components/AgentDashboard. */
"use client";

import { useParams, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { AppShell } from "../../../components/app-shell";
import { PageContainer } from "../../../components/page-shell";
import { useAgents } from "../../../lib/hooks/agents";
import { AgentDashboard } from "../_components/AgentDashboard";
import { periodOf } from "../_components/AgentDashboard/helpers";

export default function AgentEvalDashboardPage() {
  const t = useTranslations("eval.page");
  const { agentId } = useParams<{ agentId: string }>();
  const days = periodOf(useSearchParams().get("days"));
  const { data: agents } = useAgents();
  const name = agents?.find((agent) => agent.id === agentId)?.name ?? agentId;
  const crumb = [
    { label: t("crumbSkillsLab") },
    { label: t("crumbEvalDashboard"), href: "/evals" },
    { label: name },
  ];

  return (
    <AppShell crumb={crumb}>
      <PageContainer>
        <AgentDashboard agentId={agentId} days={days} />
      </PageContainer>
    </AppShell>
  );
}
