/* One agent of the PR page picker: checkbox, name, "disabled" mark and estimate (AC-29, AC-43). */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import type { AgentListItem } from "@devdigest/shared";
import { Icon } from "@devdigest/ui";
import { CostValue } from "@/components/review-run/CostValue/CostValue";
import { agentEstimateLabel } from "@/components/multi-agent/estimate";
import { s } from "./styles";

function EstimateText({ estimate }: { estimate: AgentListItem["estimate"] }) {
  const t = useTranslations("prReview.runReview");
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

export function AgentOption({
  agent,
  checked,
  onToggle,
}: {
  agent: AgentListItem;
  checked: boolean;
  onToggle: (id: string) => void;
}) {
  const t = useTranslations("prReview.runReview");
  return (
    <li>
      <label style={s.option}>
        <input
          type="checkbox"
          checked={checked}
          onChange={() => onToggle(agent.id)}
          style={s.checkbox}
        />
        <Icon.Cpu size={14} style={{ color: "var(--text-muted)", flexShrink: 0 }} />
        <span style={s.optionName}>{agent.name}</span>
        {!agent.enabled && <span style={s.disabledTag}>{t("disabled")}</span>}
        <EstimateText estimate={agent.estimate} />
      </label>
    </li>
  );
}
