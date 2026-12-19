import type { FindingRecord } from "@devdigest/shared";

/** Format a finding's line range ("11" when single-line, else "11-15"). */
export function lineLabel(f: Pick<FindingRecord, "start_line" | "end_line">): string {
  return f.start_line === f.end_line ? `${f.start_line}` : `${f.start_line}-${f.end_line}`;
}

/** The agent that produced a finding's review: its id (null once deleted) and whether it is
    still in the agent list (`undefined` while that list is unknown). */
export interface FindingAgent {
  id: string | null;
  exists?: boolean;
}

/** Whether "Turn into eval case" opens the case editor, or why it is disabled. */
export type EvalCaseAction =
  { kind: "available"; href: string } | { kind: "disabled"; reason: "undecided" | "agentDeleted" };

/** EP AC-1, AC-2, AC-3, AC-7. A deleted agent wins over an undecided finding, matching the
    draft API, which answers `agent_missing` before `finding_undecided`. While the agent list is
    unknown the action stays available, and the editor shows the API's refusal if any. */
export function evalCaseAction(
  finding: Pick<FindingRecord, "id" | "accepted_at" | "dismissed_at">,
  agent: FindingAgent,
): EvalCaseAction {
  if (agent.id === null || agent.exists === false) {
    return { kind: "disabled", reason: "agentDeleted" };
  }
  if (!finding.accepted_at && !finding.dismissed_at)
    return { kind: "disabled", reason: "undecided" };
  const query = new URLSearchParams({ finding: finding.id });
  return { kind: "available", href: `/agents/${encodeURIComponent(agent.id)}/evals/new?${query}` };
}
