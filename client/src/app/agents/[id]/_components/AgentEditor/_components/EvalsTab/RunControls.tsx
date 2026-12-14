"use client";

import { useId, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@devdigest/ui";
import { RunEvalsConfirm } from "@/components/evals";
import { evalFailureCode, useEvalRunEstimate, useStartEvalRun } from "@/lib/hooks/evals";
import { notify } from "@/lib/toast";
import type { RunBlocker } from "./helpers";
import { s } from "./styles";

/** AC-22, AC-57: the trial counts a run can use; the default is 1. */
const TRIAL_COUNTS = [1, 2, 3, 4, 5] as const;

/** AC-57: "Run evals" with its trial count selector. The button is disabled while the cases load,
    and with its reason when the agent has no cases (AC-28) or an active run (AC-29). It opens the
    confirmation of AC-22; nothing starts before the user confirms. */
export function RunControls({
  agentId,
  ready,
  blocker,
}: {
  agentId: string;
  ready: boolean;
  blocker: RunBlocker | null;
}) {
  const t = useTranslations("eval.evalsTab");
  const trialsId = useId();
  const hintId = useId();
  const [trials, setTrials] = useState(1);
  const [confirming, setConfirming] = useState(false);
  const hint = blocker ? t(`blocked.${blocker}`) : null;

  return (
    <>
      <label htmlFor={trialsId} style={s.label}>
        {t("trials")}
      </label>
      <select
        id={trialsId}
        value={trials}
        onChange={(event) => setTrials(Number(event.target.value))}
        style={s.select}
      >
        {TRIAL_COUNTS.map((count) => (
          <option key={count} value={count}>
            {count}
          </option>
        ))}
      </select>
      {/* A disabled button gets no pointer events in some browsers, so the wrapper holds the tooltip. */}
      <span title={hint ?? undefined}>
        <Button
          type="button"
          kind="secondary"
          size="sm"
          icon="Play"
          disabled={!ready || hint !== null}
          aria-describedby={hint ? hintId : undefined}
          onClick={() => setConfirming(true)}
        >
          {t("runEvals")}
        </Button>
      </span>
      {hint && (
        <span id={hintId} hidden>
          {hint}
        </span>
      )}
      {confirming && (
        <AgentRunConfirm agentId={agentId} trials={trials} onClose={() => setConfirming(false)} />
      )}
    </>
  );
}

/** The agent's estimate and start request behind the shared confirmation. A 409 `run_active`
    closes it: the run views are refreshed by `useStartEvalRun`, so the page shows the active run
    (AC-29). Other failures keep it open for a retry; the global toast names them. */
function AgentRunConfirm({
  agentId,
  trials,
  onClose,
}: {
  agentId: string;
  trials: number;
  onClose: () => void;
}) {
  const t = useTranslations("eval.evalsTab");
  const estimate = useEvalRunEstimate(agentId, trials);
  const start = useStartEvalRun(agentId);
  // `isPending` reaches the button a tick late; a second click must not start a second run.
  const sending = useRef(false);

  async function confirm() {
    if (sending.current) return;
    sending.current = true;
    try {
      await start.mutateAsync(trials);
      notify.success(t("started", { trials }));
      onClose();
    } catch (error) {
      if (evalFailureCode(error) === "run_active") onClose();
    } finally {
      sending.current = false;
    }
  }

  return (
    <RunEvalsConfirm
      trials={trials}
      estimate={estimate.data}
      estimateFailed={estimate.isError}
      starting={start.isPending}
      onConfirm={() => void confirm()}
      onClose={onClose}
    />
  );
}
