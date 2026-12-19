/* Step 2 of Configure run: a checkbox card per agent (AC-37, AC-38, AC-41, AC-43). */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import type { AgentListItem } from "@devdigest/shared";
import { CostValue } from "@/components/review-run/CostValue/CostValue";
import { agentEstimateLabel } from "@/components/multi-agent/estimate";
import { EmptyBlock } from "./EmptyBlock";
import { s } from "./styles";

function EstimateText({ estimate }: { estimate: AgentListItem["estimate"] }) {
  const t = useTranslations("runs.page.configure");
  const label = agentEstimateLabel(estimate);
  if (!label) return <span style={s.estimate}>{t("noEstimate")}</span>;
  return (
    <span style={s.estimate}>
      {label.time}
      {label.costUsd != null && (
        <>
          {" · "}
          <CostValue usd={label.costUsd} estimated />
        </>
      )}
    </span>
  );
}

function AgentCard({
  agent,
  checked,
  onToggle,
}: {
  agent: AgentListItem;
  checked: boolean;
  onToggle: (id: string) => void;
}) {
  const t = useTranslations("runs.page.configure");
  return (
    <li>
      <label style={s.card(checked)}>
        <input
          type="checkbox"
          checked={checked}
          onChange={() => onToggle(agent.id)}
          style={s.checkbox}
          aria-label={agent.name}
        />
        <div style={s.cardBody}>
          <div style={s.cardTop}>
            <span style={s.cardName}>
              {agent.name}
              {!agent.enabled && <span style={s.disabledTag}>{t("disabled")}</span>}
            </span>
            <EstimateText estimate={agent.estimate} />
          </div>
          {agent.description && <p style={s.description}>{agent.description}</p>}
        </div>
      </label>
    </li>
  );
}

export function AgentCards({
  agents,
  loaded,
  pullPicked,
  checked,
  onToggle,
}: {
  agents: AgentListItem[];
  /** The agents have been read, so an empty list means the workspace has none. */
  loaded: boolean;
  pullPicked: boolean;
  checked: Set<string>;
  onToggle: (id: string) => void;
}) {
  const t = useTranslations("runs.page.configure");

  if (loaded && agents.length === 0) {
    return (
      <EmptyBlock
        icon="Cpu"
        title={t("noAgents.title")}
        body={t("noAgents.body")}
        cta={t("noAgents.cta")}
        href="/agents"
      />
    );
  }
  if (!pullPicked) {
    return (
      <EmptyBlock
        icon="GitPullRequest"
        title={t("pickPrFirst.title")}
        body={t("pickPrFirst.body")}
      />
    );
  }
  return (
    <ul style={s.list}>
      {agents.map((agent) => (
        <AgentCard
          key={agent.id}
          agent={agent}
          checked={checked.has(agent.id)}
          onToggle={onToggle}
        />
      ))}
    </ul>
  );
}
