"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import type { EvalRunAllResponse } from "@devdigest/shared/contracts/eval";
import { Button } from "@devdigest/ui";
import { RunEvalsConfirm } from "@/components/evals";
import { useEvalRunAllEstimate, useRunAllEvals } from "@/lib/hooks/evals";
import { TrialsSelect } from "../TrialsSelect";

/** "Run all agents" with its trial count (EP AC-22, AC-60). Nothing starts before the user
    confirms; the answer, with the skipped agents, goes to `onStarted`. */
export function RunAllAgents({
  ready,
  onStarted,
}: {
  ready: boolean;
  onStarted: (result: EvalRunAllResponse) => void;
}) {
  const t = useTranslations("eval.runAll");
  const [trials, setTrials] = useState(1);
  const [confirming, setConfirming] = useState(false);

  return (
    <>
      <TrialsSelect value={trials} onChange={setTrials} />
      <Button
        type="button"
        kind="primary"
        size="sm"
        icon="Play"
        disabled={!ready}
        onClick={() => setConfirming(true)}
      >
        {t("button")}
      </Button>
      {confirming && (
        <RunAllConfirm trials={trials} onStarted={onStarted} onClose={() => setConfirming(false)} />
      )}
    </>
  );
}

/** The estimate over the agents that would run, and the start request, behind the shared
    confirmation. A failure keeps it open for a retry; the global toast names it. */
function RunAllConfirm({
  trials,
  onStarted,
  onClose,
}: {
  trials: number;
  onStarted: (result: EvalRunAllResponse) => void;
  onClose: () => void;
}) {
  const t = useTranslations("eval.runAll");
  const estimate = useEvalRunAllEstimate(trials);
  const runAll = useRunAllEvals();
  // `isPending` reaches the button a tick late; a second click must not start the runs twice.
  const sending = useRef(false);

  async function confirm() {
    if (sending.current) return;
    sending.current = true;
    try {
      onStarted(await runAll.mutateAsync(trials));
      onClose();
    } catch {
      // The global mutation toast names the failure; the dialog stays open for a retry.
    } finally {
      sending.current = false;
    }
  }

  return (
    <RunEvalsConfirm
      title={t("title")}
      trials={trials}
      estimate={estimate.data}
      estimateFailed={estimate.isError}
      starting={runAll.isPending}
      onConfirm={() => void confirm()}
      onClose={onClose}
    />
  );
}
