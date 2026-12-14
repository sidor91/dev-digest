"use client";

import { useId, useState } from "react";
import type { EvalRun } from "@devdigest/shared/contracts/eval";
import { Button } from "@devdigest/ui";
import { runEvalAvailability, type RunBlocker } from "./helpers";
import { RunEvalsConfirm } from "./RunEvalsConfirm";
import { TrialsSelect } from "./TrialsSelect";
import { useStartRunConfirm } from "./useStartRunConfirm";

/** The words of one place that starts an agent's run: the Evals tab says "Run evals", the agent
    dashboard "Run eval". */
export interface RunEvalTexts {
  label: string;
  /** The confirmation's title; "Run evals?" when omitted. */
  confirmTitle?: string;
  blocked: Record<RunBlocker, string>;
  started: (trials: number) => string;
}

/** An agent's "Run evals" with its trial count (EP AC-22, AC-57, AC-61). It is disabled until the
    agent's cases and runs are known, and with its reason when the agent has no cases (AC-28) or
    an active run (AC-29). It opens the confirmation of AC-22; nothing starts before the user
    confirms. */
export function RunEvalButton({
  agentId,
  caseCount,
  runs,
  kind,
  texts,
}: {
  agentId: string;
  /** Undefined while the cases load. */
  caseCount: number | undefined;
  /** Undefined while the runs load. */
  runs: readonly EvalRun[] | undefined;
  kind: "primary" | "secondary";
  texts: RunEvalTexts;
}) {
  const hintId = useId();
  const [trials, setTrials] = useState(1);
  const [confirming, setConfirming] = useState(false);
  const { ready, blocker } = runEvalAvailability(caseCount, runs);
  const hint = blocker ? texts.blocked[blocker] : null;

  return (
    <>
      <TrialsSelect value={trials} onChange={setTrials} />
      {/* A disabled button gets no pointer events in some browsers, so the wrapper holds the tooltip. */}
      <span title={hint ?? undefined}>
        <Button
          type="button"
          kind={kind}
          size="sm"
          icon="Play"
          disabled={!ready || hint !== null}
          aria-describedby={hint ? hintId : undefined}
          onClick={() => setConfirming(true)}
        >
          {texts.label}
        </Button>
      </span>
      {hint && (
        <span id={hintId} hidden>
          {hint}
        </span>
      )}
      {confirming && (
        <RunConfirm
          agentId={agentId}
          trials={trials}
          texts={texts}
          onClose={() => setConfirming(false)}
        />
      )}
    </>
  );
}

function RunConfirm({
  agentId,
  trials,
  texts,
  onClose,
}: {
  agentId: string;
  trials: number;
  texts: RunEvalTexts;
  onClose: () => void;
}) {
  const run = useStartRunConfirm({ agentId, trials, startedText: texts.started(trials), onClose });
  return (
    <RunEvalsConfirm
      title={texts.confirmTitle}
      trials={trials}
      estimate={run.estimate}
      estimateFailed={run.estimateFailed}
      starting={run.starting}
      onConfirm={run.confirm}
      onClose={onClose}
    />
  );
}
