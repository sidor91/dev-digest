"use client";

import { useCallback, useRef, useState } from "react";
import type { EvalCaseResult } from "@devdigest/shared/contracts/eval";
import { useTrialSavedEvalCase } from "@/lib/hooks/evals";

/** The row trials of the Evals tab: each case's latest trial result and the cases whose trial
    runs now. */
export interface CaseTrials {
  results: ReadonlyMap<string, EvalCaseResult>;
  running: ReadonlySet<string>;
  run: (caseId: string) => void;
}

function withKey<T>(map: ReadonlyMap<string, T>, key: string, value: T): Map<string, T> {
  return new Map(map).set(key, value);
}

function withoutKey<T>(map: ReadonlyMap<string, T>, key: string): Map<string, T> {
  const next = new Map(map);
  next.delete(key);
  return next;
}

function toggled(set: ReadonlySet<string>, key: string, on: boolean): Set<string> {
  const next = new Set(set);
  if (on) next.add(key);
  else next.delete(key);
  return next;
}

/** AC-21: row trials that last until the user leaves the agent page. The agent editor holds them
    above its tabs, so switching to another tab and back keeps the results (review R-C2). A new
    trial of a case replaces its earlier result; a failed one leaves none, and the global toast
    names the error. Nothing is stored. */
export function useCaseTrials(): CaseTrials {
  const { mutateAsync } = useTrialSavedEvalCase();
  const [results, setResults] = useState<ReadonlyMap<string, EvalCaseResult>>(new Map());
  const [running, setRunning] = useState<ReadonlySet<string>>(new Set());
  // `running` reaches the button a tick late; a second click must not start a second trial.
  const sent = useRef(new Set<string>());

  const run = useCallback(
    async (caseId: string) => {
      if (sent.current.has(caseId)) return;
      sent.current.add(caseId);
      setRunning((current) => toggled(current, caseId, true));
      setResults((current) => withoutKey(current, caseId));
      try {
        const result = await mutateAsync(caseId);
        setResults((current) => withKey(current, caseId, result));
      } catch {
        // The global mutation toast reports the failure.
      } finally {
        sent.current.delete(caseId);
        setRunning((current) => toggled(current, caseId, false));
      }
    },
    [mutateAsync],
  );

  return { results, running, run: (caseId) => void run(caseId) };
}
