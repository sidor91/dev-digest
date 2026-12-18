/* The run button of Configure run with the estimated total time and cost and "parallel"
   next to it (AC-37, AC-39, AC-45). */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Button } from "@devdigest/ui";
import { CostValue } from "@/components/review-run/CostValue/CostValue";
import { MAX_AGENTS_PER_RUN, exceedsAgentLimit } from "@/components/multi-agent/agent-selection";
import { formatEstimateDuration, type LaunchEstimate } from "@/components/multi-agent/estimate";
import { s } from "./styles";

function EstimateSummary({ estimate }: { estimate: LaunchEstimate | null }) {
  const t = useTranslations("runs.page.configure");
  return (
    <span data-testid="run-estimate" style={s.runSummary}>
      {estimate ? formatEstimateDuration(estimate.durationMs) : t("noEstimate")}
      {estimate?.costUsd != null && (
        <>
          {" · "}
          <CostValue usd={estimate.costUsd} estimated />
        </>
      )}
      {" · "}
      {t("parallel")}
      {estimate && estimate.notIncluded > 0 && (
        <>
          {" · "}
          {t("notIncluded", { count: estimate.notIncluded })}
        </>
      )}
    </span>
  );
}

export function RunBar({
  count,
  runnable,
  pending,
  estimate,
  onRun,
}: {
  count: number;
  runnable: boolean;
  pending: boolean;
  /** Null: no picked agent has an estimate. Ignored while the button is disabled. */
  estimate: LaunchEstimate | null;
  onRun: () => void;
}) {
  const t = useTranslations("runs.page.configure");
  return (
    <div style={s.runRow}>
      <Button
        type="button"
        kind="primary"
        icon="Users"
        disabled={!runnable}
        loading={pending}
        onClick={onRun}
      >
        {t("runMulti", { count })}
      </Button>
      {runnable && <EstimateSummary estimate={estimate} />}
      {exceedsAgentLimit(count) && (
        <span style={s.limitNote}>{t("tooManyAgents", { max: MAX_AGENTS_PER_RUN })}</span>
      )}
    </div>
  );
}
