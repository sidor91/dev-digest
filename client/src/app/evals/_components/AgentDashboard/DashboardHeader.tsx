"use client";

import { useId, type ReactNode } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import type { AgentListItem } from "@devdigest/shared";
import type { EvalAgentDashboard } from "@devdigest/shared/contracts/eval";
import { Badge, Icon } from "@devdigest/ui";
import type { EvalPeriodDays } from "@/lib/hooks/evals";
import { s as shared } from "../styles";
import { dashboardHref, PERIODS, periodSummary } from "./helpers";
import { s } from "./styles";

/** The agent dashboard's header (design-03): "All agents", the agent's name and model, the run
    count and case set of the period, and the agent picker and period filter (AC-61). The chosen
    agent and period live in the URL. `actions` holds "Run eval". */
export function DashboardHeader({
  agentId,
  days,
  agents,
  board,
  actions,
}: {
  agentId: string;
  days: EvalPeriodDays;
  agents: readonly AgentListItem[] | undefined;
  board: EvalAgentDashboard | undefined;
  actions: ReactNode;
}) {
  const t = useTranslations("eval.agentDashboard");
  const agent = agents?.find((item) => item.id === agentId);

  return (
    <>
      <Link href="/evals" style={s.back}>
        <Icon.ChevronLeft size={14} aria-hidden />
        {t("allAgents")}
      </Link>
      <div style={s.header}>
        <div style={s.headerText}>
          <div style={s.titleRow}>
            <h1 style={s.title} title={agent?.name}>
              {agent?.name ?? agentId}
            </h1>
            {agent && <Badge mono>{agent.model}</Badge>}
          </div>
          {board && <Subtitle board={board} days={days} />}
        </div>
        <div style={s.controls}>
          <AgentPicker agentId={agentId} days={days} agents={agents} />
          <PeriodSelect agentId={agentId} days={days} />
          {actions}
        </div>
      </div>
    </>
  );
}

function Subtitle({ board, days }: { board: EvalAgentDashboard; days: number }) {
  const t = useTranslations("eval.agentDashboard");
  const { runs, caseSet } = periodSummary(board);
  const parts = [
    t("subtitle", { runs, days }),
    ...(caseSet ? [t("caseSet", { label: caseSet.label, cases: caseSet.cases })] : []),
  ];
  return <p style={s.subtitle}>{parts.join(" · ")}</p>;
}

/** AC-61: another agent opens its own dashboard with the same period. */
function AgentPicker({
  agentId,
  days,
  agents,
}: {
  agentId: string;
  days: number;
  agents: readonly AgentListItem[] | undefined;
}) {
  const t = useTranslations("eval.agentDashboard");
  const router = useRouter();
  const search = useSearchParams();
  const id = useId();
  // The current agent stays selectable while the list loads or when it is not listed.
  const options = agents?.some((item) => item.id === agentId)
    ? agents
    : [{ id: agentId, name: agentId }, ...(agents ?? [])];

  return (
    <span style={shared.control}>
      <label htmlFor={id} style={shared.controlLabel}>
        {t("agentPicker")}
      </label>
      <select
        id={id}
        value={agentId}
        onChange={(event) => router.push(dashboardHref(event.target.value, search, days))}
        style={{ ...shared.select, maxWidth: 220 }}
      >
        {options.map((item) => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
      </select>
    </span>
  );
}

/** AC-61: the period filter of 7, 30 or 90 days; the choice replaces the URL's `days`. */
function PeriodSelect({ agentId, days }: { agentId: string; days: EvalPeriodDays }) {
  const t = useTranslations("eval.agentDashboard");
  const router = useRouter();
  const search = useSearchParams();
  const id = useId();

  return (
    <span style={shared.control}>
      <label htmlFor={id} style={shared.controlLabel}>
        {t("period")}
      </label>
      <select
        id={id}
        value={days}
        onChange={(event) =>
          router.replace(dashboardHref(agentId, search, Number(event.target.value)))
        }
        style={shared.select}
      >
        {PERIODS.map((period) => (
          <option key={period} value={period}>
            {t("periodOption", { days: period })}
          </option>
        ))}
      </select>
    </span>
  );
}
