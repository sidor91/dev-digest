"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Badge } from "@devdigest/ui";
import type { EvalCaseResult } from "@devdigest/shared/contracts/eval";
import { CaseResultLists } from "@/components/evals/CaseResults";
import { trialResultView } from "@/components/evals/helpers";
import { s } from "./styles";

const TONE = { passed: "ok", failed: "fail", errored: "error" } as const;

/** A trial run's outcome (AC-20): pass, fail or error, expected and kept counts unless it errored
    (AC-32), duration and cost, each expectation's outcome, and the kept and dropped findings.
    Nothing here is stored. All finding text is plain text (EP Untrusted inputs). */
export function TrialResult({ result }: { result: EvalCaseResult }) {
  const t = useTranslations("eval.caseEditor.trial");
  const view = trialResultView(result);
  const { duration, cost } = view;
  const summary = view.counts
    ? t("summary", { ...view.counts, duration, cost })
    : t("summaryErrored", { duration, cost });

  return (
    <section aria-label={t("region")} style={s.result(TONE[view.outcome])}>
      <div style={s.resultHead}>
        <strong>{t(view.outcome)}</strong>
        <Badge>{t("label")}</Badge>
        <span>{summary}</span>
      </div>
      {view.error && <p style={s.error}>{view.error}</p>}
      {view.outcome !== "errored" && <CaseResultLists result={result} />}
    </section>
  );
}
