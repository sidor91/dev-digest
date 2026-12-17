/* "Fail CI on": the agent's `ci_fail_on`, the same value as the CI gate on the Config tab (AC-55).
   A change is saved at once and reaches a repository with its next "Update CI config" PR. */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { SelectInput } from "@devdigest/ui";
import type { Agent, CiFailOn } from "@devdigest/shared";
import { useUpdateAgent } from "@/lib/hooks/agents";
import { CI_FAIL_ON_VALUES } from "../ConfigTab/constants";
import { s } from "./styles";

const LABEL_ID = "ci-fail-on-label";

export function FailOnControl({ agent }: { agent: Agent }) {
  const t = useTranslations("ci.ciTab");
  const labels = useTranslations("agents.config.ciFailOnOptions");
  const update = useUpdateAgent();
  // Show the chosen value while it is being saved, so the select does not jump back.
  const value = update.isPending
    ? (update.variables.patch.ci_fail_on ?? agent.ci_fail_on)
    : agent.ci_fail_on;
  const options = CI_FAIL_ON_VALUES.map((v) => ({ value: v, label: labels(v) }));

  function change(next: string) {
    update.mutate({ id: agent.id, patch: { ci_fail_on: next as CiFailOn } });
  }

  return (
    <div role="group" aria-labelledby={LABEL_ID} style={s.failOn}>
      <span id={LABEL_ID} style={s.failOnLabel}>
        {t("failOn")}
      </span>
      <SelectInput value={value} onChange={change} options={options} mono={false} />
      <p style={s.failOnNote}>{t("failOnNote")}</p>
    </div>
  );
}
