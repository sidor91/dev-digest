"use client";

import { useRef } from "react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import type { EvalCaseListItem } from "@devdigest/shared/contracts/eval";
import { Icon } from "@devdigest/ui";
import { useDeleteEvalCase } from "@/lib/hooks/evals";
import { caseChip, expectationCounts } from "./helpers";
import { s } from "./styles";
import { TrialLine } from "./TrialLine";
import type { CaseTrials } from "./useCaseTrials";

const RESULT_ICON = {
  passed: Icon.CheckCircle,
  failed: Icon.XCircle,
  errored: Icon.AlertTriangle,
  not_run: Icon.Dot,
} as const;

/** AC-57: a case's name, expectation summary, severity · category chip and result in the latest
    finished run, with play (AC-21), edit and delete (AC-19). Its trial result comes from `trials`,
    which the agent editor keeps until the user leaves the page. All case text is plain text (EP
    Untrusted inputs). */
export function CaseRow({
  agentId,
  item,
  trials,
}: {
  agentId: string;
  item: EvalCaseListItem;
  trials: CaseTrials;
}) {
  const t = useTranslations("eval.evalsTab");
  const ResultIcon = RESULT_ICON[item.latest_result];
  const latest = t("latest.label", { result: t(`latest.${item.latest_result}`) });
  const trialRunning = trials.running.has(item.id);

  return (
    <li aria-label={item.name} style={s.row}>
      <ResultIcon size={16} aria-hidden style={s.resultIcon(item.latest_result)} />
      <div style={s.rowMain}>
        <span style={s.rowName} title={item.name}>
          {item.name}
        </span>
        <span style={s.rowMeta}>
          <ExpectationSummary item={item} /> · {latest}
        </span>
        <TrialLine running={trialRunning} result={trials.results.get(item.id)} />
      </div>
      <CaseChip item={item} />
      <CaseActions
        agentId={agentId}
        item={item}
        trialRunning={trialRunning}
        onTrial={() => trials.run(item.id)}
      />
    </li>
  );
}

function CaseActions({
  agentId,
  item,
  trialRunning,
  onTrial,
}: {
  agentId: string;
  item: EvalCaseListItem;
  trialRunning: boolean;
  onTrial: () => void;
}) {
  const t = useTranslations("eval.evalsTab");
  const remove = useDeleteEvalCase(agentId);
  const editHref = `/agents/${encodeURIComponent(agentId)}/evals/${encodeURIComponent(item.id)}`;
  const playLabel = t("trial.play", { name: item.name });
  const editLabel = t("edit", { name: item.name });
  const deleteLabel = t("delete", { name: item.name });

  // `isPending` reaches the button a tick late; a second click must not send a second delete.
  const deleting = useRef(false);

  function deleteCase() {
    if (deleting.current) return;
    if (!window.confirm(t("deleteConfirm", { name: item.name }))) return;
    deleting.current = true;
    remove.mutate(item.id, {
      onSettled: () => {
        deleting.current = false;
      },
    });
  }

  return (
    <div style={s.rowActions}>
      <button
        type="button"
        aria-label={playLabel}
        title={playLabel}
        disabled={trialRunning}
        onClick={onTrial}
        style={s.iconButton}
      >
        <Icon.Play size={15} aria-hidden />
      </button>
      <Link href={editHref} aria-label={editLabel} title={editLabel} style={s.iconLink}>
        <Icon.Edit size={15} aria-hidden />
      </Link>
      <button
        type="button"
        aria-label={deleteLabel}
        title={deleteLabel}
        disabled={remove.isPending}
        onClick={deleteCase}
        style={s.iconButton}
      >
        <Icon.Trash size={15} aria-hidden />
      </button>
    </div>
  );
}

function ExpectationSummary({ item }: { item: EvalCaseListItem }) {
  const t = useTranslations("eval.evalsTab.summary");
  const counts = expectationCounts(item);
  if (counts.noFindings) return <>{t("noFindings")}</>;
  const parts = [t("findings", { count: counts.mustFind })];
  if (counts.mustNotFlag > 0) parts.push(t("mustNotFlag", { count: counts.mustNotFlag }));
  return <>{parts.join(" · ")}</>;
}

function CaseChip({ item }: { item: EvalCaseListItem }) {
  const t = useTranslations("eval.evalsTab");
  const chip = caseChip(item);
  if (!chip) return null;
  const text = chip.kind === "noFindings" ? t("chipNoFindings") : chip.text;
  return (
    <span style={s.chip} title={text}>
      {text}
    </span>
  );
}
