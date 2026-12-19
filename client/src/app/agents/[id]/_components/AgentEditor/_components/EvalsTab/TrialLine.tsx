"use client";

import { useTranslations } from "next-intl";
import type { EvalCaseResult } from "@devdigest/shared/contracts/eval";
import { trialResultView } from "@/components/evals/helpers";
import { s } from "./styles";

/** AC-21: a row's trial: "Running…" while it runs, then the result with the "trial" label. The
    caller keeps the result for as long as the tab is open; nothing is stored. */
export function TrialLine({
  running,
  result,
}: {
  running: boolean;
  result: EvalCaseResult | undefined;
}) {
  const t = useTranslations("eval.evalsTab.trial");
  if (running) return <span style={s.trialLine}>{t("running")}</span>;
  if (!result) return null;
  const view = trialResultView(result);
  const { duration, cost } = view;
  const summary = view.counts
    ? t("summary", { ...view.counts, duration, cost })
    : t("summaryErrored", { duration, cost });

  return (
    <span role="status" aria-label={t("region")} style={s.trialLine}>
      <span style={s.trialLabel}>{t("label")}</span>
      <strong style={s.trialOutcome(view.outcome)}>{t(view.outcome)}</strong>
      <span>{summary}</span>
      {view.error && <span style={s.trialError}>{view.error}</span>}
    </span>
  );
}
