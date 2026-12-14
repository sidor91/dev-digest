"use client";

import { useRef } from "react";
import { evalFailureCode, useEvalRunEstimate, useStartEvalRun } from "@/lib/hooks/evals";
import { notify } from "@/lib/toast";

/** The estimate and the start request behind the run confirmation of one agent (EP AC-22,
    AC-23). `confirm` starts the run once, however often it is pressed; on success it shows
    `startedText` and closes. A 409 `run_active` closes it too: `useStartEvalRun` refreshes the
    run views, so the page shows the active run (AC-29). Other failures keep it open for a retry,
    and the global toast names them. */
export function useStartRunConfirm({
  agentId,
  trials,
  startedText,
  onClose,
}: {
  agentId: string;
  trials: number;
  startedText: string;
  onClose: () => void;
}) {
  const estimate = useEvalRunEstimate(agentId, trials);
  const start = useStartEvalRun(agentId);
  // `isPending` reaches the button a tick late; a second click must not start a second run.
  const sending = useRef(false);

  async function confirm() {
    if (sending.current) return;
    sending.current = true;
    try {
      await start.mutateAsync(trials);
      notify.success(startedText);
      onClose();
    } catch (error) {
      if (evalFailureCode(error) === "run_active") onClose();
    } finally {
      sending.current = false;
    }
  }

  return {
    estimate: estimate.data,
    estimateFailed: estimate.isError,
    starting: start.isPending,
    confirm: () => void confirm(),
  };
}
