"use client";

import { useTranslations } from "next-intl";
import type { Crumb } from "@devdigest/ui";
import { useAgent } from "../../../../../../lib/hooks/agents";

/** The case editor pages' breadcrumb: Skills Lab › Agents › <agent> (its Evals tab) › <page>. */
export function useCaseCrumb(agentId: string, page: "crumbNewCase" | "crumbEvalCase"): Crumb[] {
  const t = useTranslations("eval.page");
  const { data: agent } = useAgent(agentId);
  return [
    { label: t("crumbSkillsLab") },
    { label: t("crumbAgents"), href: "/agents" },
    { label: agent?.name ?? "Agent", href: `/agents/${encodeURIComponent(agentId)}?tab=evals` },
    { label: t(page) },
  ];
}
