"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Tabs } from "@devdigest/ui";
import type { Agent } from "@devdigest/shared";
import { ConfigTab } from "./_components/ConfigTab";
import { ContextTab } from "./_components/ContextTab";
import { EvalsTab } from "./_components/EvalsTab";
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
        <TabBody agent={agent} tab={tab} />
      </div>
    </div>
  );
}

function TabBody({ agent, tab }: { agent: Agent; tab: string }) {
  if (tab === "skills") return <SkillsTab key={agent.id} agentId={agent.id} />;
  if (tab === "context") return <ContextTab key={agent.id} agentId={agent.id} />;
  if (tab === "evals") return <EvalsTab key={agent.id} agentId={agent.id} />;
  return <ConfigTab agent={agent} />;
}
