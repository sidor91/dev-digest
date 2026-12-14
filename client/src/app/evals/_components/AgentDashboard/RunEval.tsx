"use client";

import { useTranslations } from "next-intl";
import type { EvalRun } from "@devdigest/shared/contracts/eval";
import { RunEvalButton, type RunEvalTexts } from "@/components/evals";
import { useEvalCases } from "@/lib/hooks/evals";

/** AC-61: "Run eval" with its trial count. It is disabled until the agent's cases and runs load,
    and with its reason when the agent has no cases (AC-28), an active run (AC-29) or a case list
    that failed to load. It opens the confirmation of AC-22. */
export function RunEval({
  agentId,
  runs,
}: {
  agentId: string;
  runs: readonly EvalRun[] | undefined;
}) {
  const t = useTranslations("eval.agentDashboard");
  const cases = useEvalCases(agentId);
  const texts: RunEvalTexts = {
    label: t("runEval"),
    confirmTitle: t("runEvalTitle"),
    blocked: { no_cases: t("noCases"), run_active: t("runActive") },
    casesFailed: t("casesFailed"),
    started: (trials) => t("started", { trials }),
  };
  return (
    <RunEvalButton
      agentId={agentId}
      caseCount={cases.data?.length}
      casesFailed={cases.isError}
      runs={runs}
      kind="primary"
      texts={texts}
    />
  );
}
