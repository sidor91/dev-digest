export type PromotedProvider = 'openai' | 'anthropic' | 'openrouter';
export type PromotedStrategy = 'single-pass' | 'map-reduce' | 'auto';
export type PromotedCiFailOn = 'never' | 'critical' | 'warning' | 'any';

/**
 * The agent fields and skills a Promote sets (EP AC-53). The skills are
 * linked in this order, enabled, and every other link is removed.
 */
export interface PromotedConfig {
  provider: PromotedProvider;
  model: string;
  system_prompt: string;
  strategy: PromotedStrategy;
  skills: readonly { id: string }[];
}

/** The agent as it is when the Promote holds its lock: its fields and all its skill links in link order. */
export interface LockedAgentConfig {
  provider: string;
  model: string;
  system_prompt: string;
  strategy: string;
  links: readonly { skill_id: string; enabled: boolean }[];
}

/**
 * Decides over the locked state whether the Promote applies: `skill_missing`
 * when a skill of the config no longer exists, `already_current` when the
 * agent already has it (EP AC-54, AC-56). The caller owns the rule, so the
 * refusal follows the same rule as the Promote button.
 */
export type PromoteCheck = (
  config: PromotedConfig,
  current: LockedAgentConfig,
  existingSkillIds: ReadonlySet<string>,
) => 'available' | 'already_current' | 'skill_missing';

/** The agent after a Promote, with the fields of the `Agent` contract. */
export interface PromotedAgent {
  id: string;
  name: string;
  description: string;
  provider: PromotedProvider;
  model: string;
  system_prompt: string;
  output_schema: unknown;
  enabled: boolean;
  version: number;
  strategy: PromotedStrategy;
  ci_fail_on: PromotedCiFailOn;
  repo_intel: boolean;
}

export type PromoteConfigResult =
  | { kind: 'promoted'; agent: PromotedAgent }
  | { kind: 'agent_not_found' }
  | { kind: 'already_current' }
  /** The ids of the config's skills that no longer exist, in the config's order. */
  | { kind: 'skill_missing'; skill_ids: string[] };

/**
 * Promote as one atomic operation of the agents module (EP Module
 * interactions): it sets the agent's provider, model, system prompt and
 * strategy, replaces its skill links, and writes a new agent version, or
 * changes nothing.
 */
export interface AgentConfigPromoter {
  promote(
    workspaceId: string,
    agentId: string,
    config: PromotedConfig,
    check: PromoteCheck,
  ): Promise<PromoteConfigResult>;
}
