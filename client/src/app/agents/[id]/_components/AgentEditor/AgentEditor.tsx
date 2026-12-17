"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Tabs } from "@devdigest/ui";
import type { Agent } from "@devdigest/shared";
import { CiTab } from "./_components/CiTab";
import { ConfigTab } from "./_components/ConfigTab";
import { ContextTab } from "./_components/ContextTab";
import { EvalsTab, useCaseTrials, type CaseTrials } from "./_components/EvalsTab";
import { SkillsTab } from "./_components/SkillsTab/SkillsTab";
import { TABS } from "./constants";
import { s } from "./styles";

export function AgentEditor({
  agent,
  tab,
  onTab,
}: {
  agent: Agent;
  tab: string;
  onTab: (t: string) => void;
}) {
  const t = useTranslations("agents");
  const tabs = TABS.map((tb) => ({ key: tb.key, label: t(tb.labelKey), icon: tb.icon }));
  // Held above the tabs, so the Evals tab's row trials survive a tab switch (EP AC-21).
  const caseTrials = useCaseTrials();
  return (
    <div style={s.wrap}>
      <div style={tab === "skills" ? { ...s.tabsBar, overflowX: "auto" } : s.tabsBar}>
        <Tabs
          tabs={tabs}
          value={tab}
          onChange={onTab}
          pad="0 var(--agent-editor-tabs-gutter, 24px)"
        />
      </div>
      <div style={s.body}>
        <TabBody agent={agent} tab={tab} caseTrials={caseTrials} />
      </div>
    </div>
  );
}

function TabBody({
  agent,
  tab,
  caseTrials,
}: {
  agent: Agent;
  tab: string;
  caseTrials: CaseTrials;
}) {
  if (tab === "skills") return <SkillsTab key={agent.id} agentId={agent.id} />;
  if (tab === "context") return <ContextTab key={agent.id} agentId={agent.id} />;
  if (tab === "evals") return <EvalsTab key={agent.id} agentId={agent.id} trials={caseTrials} />;
  if (tab === "ci") return <CiTab key={agent.id} agent={agent} />;
  return <ConfigTab agent={agent} />;
}
