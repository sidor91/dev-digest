"use client";

import { useTranslations } from "next-intl";
import type { EvalRun } from "@devdigest/shared/contracts/eval";
import { RunEvalButton, type RunEvalTexts } from "@/components/evals";

/** AC-57: "Run evals" with its trial count selector, disabled with its reason when the agent has
    no cases (AC-28), an active run (AC-29) or a case list that failed to load; the shared button opens the confirmation of AC-22. */
export function RunControls({
  agentId,
  caseCount,
  casesFailed,
  runs,
}: {
  agentId: string;
  caseCount: number | undefined;
  casesFailed: boolean;
  runs: readonly EvalRun[] | undefined;
}) {
  const t = useTranslations("eval.evalsTab");
  const texts: RunEvalTexts = {
    label: t("runEvals"),
    blocked: { no_cases: t("blocked.no_cases"), run_active: t("blocked.run_active") },
    casesFailed: t("blocked.cases_failed"),
    started: (trials) => t("started", { trials }),
  };
  return (
    <RunEvalButton
      agentId={agentId}
      caseCount={caseCount}
      casesFailed={casesFailed}
      runs={runs}
      kind="secondary"
      texts={texts}
    />
  );
}
