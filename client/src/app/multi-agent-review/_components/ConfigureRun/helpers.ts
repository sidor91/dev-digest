/* Rules of the Configure run page (spec SPEC-2026-12-17-multi-agent-review, AC-36 to AC-41).
   The agent selection rules (default selection, toggle, listed order) are the picker's. */
import type { PrMeta } from "@devdigest/shared";

/** A pull request the studio knows by id, so a multi-run can start on it. */
export type PickablePull = PrMeta & { id: string };

/** AC-36: the pull requests offered in step 1, in the listed order. */
export function pickablePulls(pulls: PrMeta[] | undefined): PickablePull[] {
  return (pulls ?? []).filter((pull): pull is PickablePull => !!pull.id);
}

/** The picked pull request, or null when none is picked or it is no longer offered (for
    example after the active repository changed). */
export function pickedPullId(pulls: PickablePull[], prId: string | null): string | null {
  return pulls.some((pull) => pull.id === prId) ? prId : null;
}

/** AC-38 "Select all": every agent, disabled ones too (AC-7 lets a disabled agent run). */
export function allAgentIds(agents: { id: string }[]): Set<string> {
  return new Set(agents.map((agent) => agent.id));
}

/** AC-37, AC-39: the run button needs a picked pull request and at least one checked agent. */
export function canRun({ prId, agentCount }: { prId: string | null; agentCount: number }): boolean {
  return prId !== null && agentCount > 0;
}
