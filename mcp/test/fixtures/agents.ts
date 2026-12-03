/**
 * Agents in the shape of the real `GET /agents` response (AgentListItem in
 * server/src/vendor/shared/contracts/knowledge.ts), with every field. The
 * canary strings stand for data the MCP server must never pass on.
 */
export const PROMPT_CANARY = 'CANARY-system-prompt';
export const SCHEMA_CANARY = 'CANARY-output-schema';

export const SECURITY_ID = '11111111-1111-4111-8111-111111111111';
export const DISABLED_ID = '22222222-2222-4222-8222-222222222222';
export const TWIN_ID = '33333333-3333-4333-8333-333333333333';

export interface ApiAgent {
  id: string;
  name: string;
  description: string;
  provider: 'openai' | 'anthropic' | 'openrouter';
  model: string;
  system_prompt: string;
  output_schema: unknown;
  enabled: boolean;
  version: number;
  strategy: 'single-pass' | 'map-reduce' | 'auto';
  ci_fail_on: 'never' | 'critical' | 'warning' | 'any';
  repo_intel: boolean;
  enabled_skill_count: number;
  stats_7d: { runs: number; accept_rate: number | null; avg_cost_usd: number | null };
}

export const securityReviewer: ApiAgent = {
  id: SECURITY_ID,
  name: 'Security Reviewer',
  description: 'Finds injection and secret-handling bugs.',
  provider: 'anthropic',
  model: 'claude-sonnet-4-5',
  system_prompt: `${PROMPT_CANARY} You are a security reviewer.`,
  output_schema: { type: 'object', note: SCHEMA_CANARY },
  enabled: true,
  version: 3,
  strategy: 'single-pass',
  ci_fail_on: 'critical',
  repo_intel: true,
  enabled_skill_count: 2,
  stats_7d: { runs: 12, accept_rate: 0.75, avg_cost_usd: 0.0421 },
};

/** Disabled, and with no priced runs: the cost is unknown, not zero. */
export const disabledReviewer: ApiAgent = {
  id: DISABLED_ID,
  name: 'Legacy Reviewer',
  description: 'Retired agent.',
  provider: 'openai',
  model: 'gpt-5',
  system_prompt: `${PROMPT_CANARY} legacy`,
  output_schema: null,
  enabled: false,
  version: 1,
  strategy: 'auto',
  ci_fail_on: 'never',
  repo_intel: false,
  enabled_skill_count: 0,
  stats_7d: { runs: 0, accept_rate: null, avg_cost_usd: null },
};

/** Same name as the security reviewer, different id: names are not unique. */
export const twinReviewer: ApiAgent = {
  ...securityReviewer,
  id: TWIN_ID,
  description: 'A second agent that reuses the name.',
  model: 'deepseek/deepseek-chat',
  provider: 'openrouter',
  strategy: 'map-reduce',
  ci_fail_on: 'warning',
  stats_7d: { runs: 3, accept_rate: 0, avg_cost_usd: 0 },
};

/** In the order the API returns them. */
export const apiAgents: ApiAgent[] = [securityReviewer, disabledReviewer, twinReviewer];
