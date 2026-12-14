"use client";

import { useTimeZone, useTranslations } from "next-intl";
import type { EvalRun } from "@devdigest/shared/contracts/eval";
import { formatStartTime, RunStatusBadge } from "@/components/evals";
import { s } from "./styles";

/** AC-29, AC-35: the agent's queued or running run, with its status and progress. The tab's
    dashboard read polls while it is active. */
export function ActiveRun({ run }: { run: EvalRun }) {
  const t = useTranslations("eval.evalsTab.activeRun");
  const timeZone = useTimeZone();
  const startedAt = formatStartTime(run.started_at, timeZone);

  return (
    <section aria-label={t("region")} style={s.activeRun}>
      <strong>{t("title")}</strong>
      <span style={s.label}>{t("details", { time: startedAt, trials: run.trials })}</span>
      <RunStatusBadge run={run} />
    </section>
  );
}
