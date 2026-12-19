/* Agent selection rules shared by the PR page agent picker and the Configure run page (spec
   SPEC-2026-12-17-multi-agent-review, AC-29 and AC-31). */

/** The part of an agent the selection rules read. */
export interface PickableAgent {
  id: string;
  enabled: boolean;
}

/** AC-29: enabled agents start checked; disabled ones start unchecked but can be checked. */
export function defaultSelection(agents: PickableAgent[]): Set<string> {
  return new Set(agents.filter((agent) => agent.enabled).map((agent) => agent.id));
}

/** A new set with `id` checked if it was not, and unchecked if it was. */
export function toggleAgent(checked: Set<string>, id: string): Set<string> {
  const next = new Set(checked);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

/** AC-31: the checked agents in the order of the agent list. */
export function checkedInListOrder(agents: PickableAgent[], checked: Set<string>): string[] {
  return agents.filter((agent) => checked.has(agent.id)).map((agent) => agent.id);
}

/** The most agents one multi-run may start; the same limit as `agent_ids` in the
    `MultiRunLaunchRequest` contract (a test keeps the two in step). */
export const MAX_AGENTS_PER_RUN = 50;

/** True when more agents are checked than one multi-run may start, so the run is blocked. */
export function exceedsAgentLimit(checkedCount: number): boolean {
  return checkedCount > MAX_AGENTS_PER_RUN;
}
