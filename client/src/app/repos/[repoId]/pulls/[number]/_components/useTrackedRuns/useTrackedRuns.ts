import React from "react";
import { usePrRuns, type ActiveRun } from "@/lib/hooks/reviews";
import { isActiveRunStatus } from "@/lib/run-status";

/** Track launched and server-observed queued or running runs even when this page is remounted. */
export function useTrackedRuns(
  prId: string | null,
  active: ActiveRun[] | undefined,
  onDone: () => void,
) {
  const [tracked, setTracked] = React.useState<string[]>([]);
  const completed = React.useRef(new Set<string>());
  const { data: runs } = usePrRuns(prId, tracked.length > 0);
  React.useEffect(() => {
    completed.current.clear();
    setTracked([]);
  }, [prId]);
  React.useEffect(() => {
    const unfinished = [
      ...(active ?? []).map((r) => r.run_id),
      ...(runs ?? []).filter((r) => isActiveRunStatus(r.status)).map((r) => r.run_id),
    ].filter((id) => !completed.current.has(id));
    if (unfinished.length)
      setTracked((ids) => {
        const next = [...new Set([...ids, ...unfinished])];
        return next.length === ids.length ? ids : next;
      });
  }, [active, runs]);
  React.useEffect(() => {
    const terminal = (runs ?? []).filter(
      (r) => tracked.includes(r.run_id) && r.status != null && !isActiveRunStatus(r.status),
    );
    if (!terminal.length) return;
    for (const run of terminal) completed.current.add(run.run_id);
    if (terminal.some((r) => r.status === "done")) onDone();
    setTracked((ids) => ids.filter((id) => !terminal.some((r) => r.run_id === id)));
  }, [runs, tracked, onDone]);
  return { runs };
}
