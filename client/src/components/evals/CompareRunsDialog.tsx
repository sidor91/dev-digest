"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import type { EvalComparison, EvalRun } from "@devdigest/shared/contracts/eval";
import { Button, Modal } from "@devdigest/ui";
import { useEvalComparison } from "../../lib/hooks/evals";
import { CaseChanges, PromptDiff, SkillChanges } from "./ComparisonChanges";
import { ComparisonWarnings, MetricDeltas, RunFacts } from "./ComparisonFacts";
import { promoteButton, versionLabel, type PromoteState } from "./helpers";
import { PromoteConfirm } from "./PromoteConfirm";
import { s } from "./styles";

/** Two runs of one agent side by side: metric changes, run facts, prompt diff, skill and case
    changes, warnings, and a Promote button per run (EP AC-49..AC-54). The server orders the
    runs older → newer, whichever id is `baseId`. */
export function CompareRunsDialog({
  baseId,
  headId,
  onClose,
}: {
  baseId: string;
  headId: string;
  onClose: () => void;
}) {
  const t = useTranslations("eval.runs.compare");
  const comparison = useEvalComparison(baseId, headId);
  const [promoting, setPromoting] = useState<EvalRun | null>(null);
  const data = comparison.data;
  const title = data
    ? t("title", { older: versionLabel(data.base), newer: versionLabel(data.head) })
    : t("titleLoading");

  return (
    <>
      <Modal
        width={960}
        title={title}
        subtitle={t("subtitle")}
        onClose={onClose}
        footer={<ComparisonFooter comparison={data} onClose={onClose} onPromote={setPromoting} />}
      >
        <ComparisonContent comparison={data} failed={comparison.isError} />
      </Modal>
      {promoting && <PromoteConfirm run={promoting} onClose={() => setPromoting(null)} />}
    </>
  );
}

function ComparisonContent({
  comparison,
  failed,
}: {
  comparison: EvalComparison | undefined;
  failed: boolean;
}) {
  const t = useTranslations("eval.runs.compare");
  if (failed) return <p style={{ ...s.body, ...s.error }}>{t("error")}</p>;
  if (!comparison) return <p style={{ ...s.body, ...s.muted }}>{t("loading")}</p>;

  return (
    <div style={s.body}>
      <ComparisonWarnings comparison={comparison} />
      <MetricDeltas comparison={comparison} />
      <RunFacts comparison={comparison} />
      <PromptDiff older={comparison.base} newer={comparison.head} />
      <SkillChanges changes={comparison.skills_changed} />
      <CaseChanges changes={comparison.case_changes} />
    </div>
  );
}

function ComparisonFooter({
  comparison,
  onClose,
  onPromote,
}: {
  comparison: EvalComparison | undefined;
  onClose: () => void;
  onPromote: (run: EvalRun) => void;
}) {
  const t = useTranslations("eval.runs.compare");
  return (
    <div style={s.footer}>
      <Button type="button" onClick={onClose}>
        {t("close")}
      </Button>
      {comparison && (
        <>
          <PromoteButton
            run={comparison.base}
            state={comparison.promote.base}
            onPromote={onPromote}
          />
          <PromoteButton
            run={comparison.head}
            state={comparison.promote.head}
            onPromote={onPromote}
          />
        </>
      )}
    </div>
  );
}

/** "Make vN current", or disabled "Already current" when it would change nothing (EP AC-53, AC-54). */
function PromoteButton({
  run,
  state,
  onPromote,
}: {
  run: EvalRun;
  state: PromoteState;
  onPromote: (run: EvalRun) => void;
}) {
  const t = useTranslations("eval.runs.compare");
  const { disabled, label } = promoteButton(state);
  const text =
    label === "already_current"
      ? t("alreadyCurrent")
      : t("promote", { version: `v${run.config.agent_version}` });
  return (
    <Button
      type="button"
      kind="primary"
      icon="GitBranch"
      disabled={disabled}
      onClick={() => onPromote(run)}
    >
      {text}
    </Button>
  );
}
