"use client";

import { useId, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@devdigest/ui";
import { RunEvalsConfirm } from "@/components/evals";
import { evalFailureCode, useEvalRunEstimate, useStartEvalRun } from "@/lib/hooks/evals";
import { notify } from "@/lib/toast";
import { TrialsSelect } from "../TrialsSelect";

/** AC-61: "Run eval" with its trial count. It is disabled while the dashboard loads and, with
    its reason, while a run of the agent is active (AC-29). It opens the confirmation of AC-22. */
export function RunEval({
  agentId,
  ready,
  runActive,
}: {
  agentId: string;
  ready: boolean;
  runActive: boolean;
}) {
  const t = useTranslations("eval.agentDashboard");
  const hintId = useId();
  const [trials, setTrials] = useState(1);
  const [confirming, setConfirming] = useState(false);
  const hint = runActive ? t("runActive") : null;

  return (
    <>
      <TrialsSelect value={trials} onChange={setTrials} />
      {/* A disabled button gets no pointer events in some browsers, so the wrapper holds the tooltip. */}
      <span title={hint ?? undefined}>
        <Button
          type="button"
          kind="primary"
          size="sm"
          icon="Play"
          disabled={!ready || runActive}
          aria-describedby={hint ? hintId : undefined}
          onClick={() => setConfirming(true)}
        >
          {t("runEval")}
        </Button>
      </span>
      {hint && (
        <span id={hintId} hidden>
          {hint}
        </span>
      )}
      {confirming && (
        <RunEvalConfirm agentId={agentId} trials={trials} onClose={() => setConfirming(false)} />
      )}
    </>
  );
}

/** The agent's estimate and start request behind the shared confirmation. A 409 `run_active`
    closes it, and the refreshed dashboard shows the active run (AC-29). Other failures keep it
    open for a retry; the global toast names them. */
function RunEvalConfirm({
  agentId,
  trials,
  onClose,
}: {
  agentId: string;
  trials: number;
  onClose: () => void;
}) {
  const t = useTranslations("eval.agentDashboard");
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
      title={t("runEvalTitle")}
      trials={trials}
      estimate={estimate.data}
      estimateFailed={estimate.isError}
      starting={start.isPending}
      onConfirm={() => void confirm()}
      onClose={onClose}
    />
  );
}
