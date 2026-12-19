"use client";

import { useTimeZone, useTranslations } from "next-intl";
import type { EvalRunDetail } from "@devdigest/shared/contracts/eval";
import { Button, Modal } from "@devdigest/ui";
import { useEvalRun } from "../../lib/hooks/evals";
import { CaseResults } from "./CaseResults";
import { erroredCount, formatRunCost, formatStartTime, passedText, versionLabel } from "./helpers";
import { RunStatusBadge } from "./RunStatusBadge";
import { s } from "./styles";

/** One run's stored results, opened from a run history row (EP AC-19, AC-32, AC-44, Edge cases):
    its status, passed and errored case-trials and cost, then each case-trial. */
export function RunDetailDialog({ runId, onClose }: { runId: string; onClose: () => void }) {
  const t = useTranslations("eval.runs.detail");
  const timeZone = useTimeZone();
  const run = useEvalRun(runId);
  const data = run.data;
  const title = data
    ? t("title", {
        version: versionLabel(data),
        time: formatStartTime(data.started_at, timeZone),
      })
    : t("titleLoading");

  return (
    <Modal
      width={860}
      title={title}
      onClose={onClose}
      footer={
        <div style={s.footer}>
          <Button type="button" onClick={onClose}>
            {t("close")}
          </Button>
        </div>
      }
    >
      <RunDetailContent run={data} failed={run.isError} />
    </Modal>
  );
}

function RunDetailContent({ run, failed }: { run: EvalRunDetail | undefined; failed: boolean }) {
  const t = useTranslations("eval.runs.detail");
  if (failed) return <p style={{ ...s.body, ...s.error }}>{t("error")}</p>;
  if (!run) return <p style={{ ...s.body, ...s.muted }}>{t("loading")}</p>;

  return (
    <div style={s.body}>
      <RunSummary run={run} />
      <CaseResults results={run.results} />
    </div>
  );
}

/** The run's status (with its failure reason), passed and errored case-trials, and cost. */
function RunSummary({ run }: { run: EvalRunDetail }) {
  const t = useTranslations("eval.runs.detail");
  const errored = erroredCount(run.metrics);

  return (
    <dl style={s.summary}>
      <dt style={s.factLabel}>{t("status")}</dt>
      <dd style={s.factValue}>
        <RunStatusBadge run={run} />
      </dd>
      {run.failure_reason && (
        <>
          <dt style={s.factLabel}>{t("failureReason")}</dt>
          <dd style={s.factValue}>{run.failure_reason}</dd>
        </>
      )}
      <dt style={s.factLabel}>{t("passed")}</dt>
      <dd style={s.factValue}>{passedText(run)}</dd>
      {errored !== null && (
        <>
          <dt style={s.factLabel}>{t("errored")}</dt>
          <dd style={s.factValue}>{t("erroredCount", { count: errored })}</dd>
        </>
      )}
      <dt style={s.factLabel}>{t("cost")}</dt>
      <dd style={s.factValue}>{formatRunCost(run)}</dd>
    </dl>
  );
}
