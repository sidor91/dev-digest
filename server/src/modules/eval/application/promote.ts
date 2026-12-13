import type { AgentConfigPromoter, PromotedAgent } from '../../agents/application/promote-config.js';
import { promoteState } from '../domain/comparison.js';
import type { EvalRunStore } from './ports.js';

export type PromoteRunResult =
  | { kind: 'promoted'; agent: PromotedAgent }
  | { kind: 'not_found' }
  | { kind: 'already_current' }
  /** The names of the run's skills that no longer exist, as the run copied them, in the run's order. */
  | { kind: 'skill_missing'; skill_names: string[] };

export interface EvalPromoteDeps {
  runs: Pick<EvalRunStore, 'get'>;
  agents: AgentConfigPromoter;
}

/**
 * Promote (EP AC-53, AC-54, AC-56): makes the configuration a run copied at
 * its start the agent's current one, through the agents module's atomic
 * operation. The agents module applies the Promote button's own rule
 * (`promoteState`) under its lock, so a refusal matches the button. Runs
 * keep their copies, so a queued or running run is not affected.
 */
export class EvalPromoteService {
  constructor(private readonly deps: EvalPromoteDeps) {}

  async promote(workspaceId: string, runId: string): Promise<PromoteRunResult> {
    const run = await this.deps.runs.get(workspaceId, runId);
    if (!run) return { kind: 'not_found' };
    const { provider, model, system_prompt, strategy, skills } = run.config;
    const result = await this.deps.agents.promote(
      workspaceId,
      run.agent_id,
      { provider, model, system_prompt, strategy, skills },
      promoteState,
    );
    switch (result.kind) {
      case 'promoted':
        return result;
      case 'agent_not_found':
        return { kind: 'not_found' };
      case 'already_current':
        return result;
      case 'skill_missing': {
        const missing = new Set(result.skill_ids);
        return { kind: 'skill_missing', skill_names: skills.filter((skill) => missing.has(skill.id)).map((skill) => skill.name) };
      }
    }
  }
}
