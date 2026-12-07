import { z } from 'zod';

/**
 * Conformance, Onboarding tour, Eval, Memory, Conventions, Skills,
 * Agents and their DTOs.
 */

// ---- Conformance ----
export const ConformanceStatus = z.enum(['implemented', 'missing', 'out_of_scope']);
export type ConformanceStatus = z.infer<typeof ConformanceStatus>;

export const ConformanceItem = z.object({
  requirement: z.string(),
  status: ConformanceStatus,
  evidence_file: z.string().nullish(),
  notes: z.string().nullish(),
});
export type ConformanceItem = z.infer<typeof ConformanceItem>;

export const Conformance = z.object({
  spec_id: z.string(),
  spec_title: z.string(),
  items: z.array(ConformanceItem),
  completeness_pct: z.number().min(0).max(100),
});
export type Conformance = z.infer<typeof Conformance>;

// ---- Onboarding tour ----
// One generated tour per repository. snake_case on the wire. `folder` is "" for the
// repository root. Nullable (not optional) fields are always present.
export const OnboardingAvailabilityReason = z.enum([
  'not_cloned',
  'not_indexed',
  'index_failed',
  'index_incomplete',
  'repo_intel_off',
]);
export type OnboardingAvailabilityReason = z.infer<typeof OnboardingAvailabilityReason>;

export const OnboardingErrorCode = z.enum([
  'missing_api_key',
  'provider_error',
  'timeout',
  'invalid_output',
  'checkout_unavailable',
  'internal',
]);
export type OnboardingErrorCode = z.infer<typeof OnboardingErrorCode>;

export const OnboardingGeneration = z.object({
  status: z.enum(['idle', 'running', 'failed']),
  error: z.object({ code: OnboardingErrorCode, message: z.string() }).nullable(),
});
export type OnboardingGeneration = z.infer<typeof OnboardingGeneration>;

export const OnboardingTour = z.object({
  commit_sha: z.string(),
  files_indexed: z.number().int().min(0),
  generated_at: z.string().datetime(),
  model: z.string(),
  tokens_in: z.number().int().min(0),
  tokens_out: z.number().int().min(0),
  cost_usd: z.number().min(0).nullable(),
  architecture: z.object({
    summary_md: z.string(),
    diagram: z.string().nullable(),
  }),
  critical_paths: z
    .array(
      z.object({
        path: z.string(),
        importers: z.number().int().min(0),
        reason: z.string().nullable(),
      }),
    )
    .max(5),
  run_steps: z.array(
    z.object({
      folder: z.string(),
      command: z.string(),
      note: z.string().nullable(),
      source_path: z.string(),
    }),
  ),
  reading_path: z
    .array(z.object({ path: z.string(), reason: z.string().nullable() }))
    .max(8),
  first_tasks: z
    .array(
      z.object({
        path: z.string(),
        line: z.number().int().min(1),
        marker: z.enum(['TODO', 'FIXME']),
        text: z.string(),
      }),
    )
    .max(10),
});
export type OnboardingTour = z.infer<typeof OnboardingTour>;

// GET 200
export const OnboardingTourState = z.object({
  availability: z.object({
    can_generate: z.boolean(),
    reason: OnboardingAvailabilityReason.nullable(),
  }),
  generation: OnboardingGeneration,
  out_of_date: z.boolean(),
  tour: OnboardingTour.nullable(),
});
export type OnboardingTourState = z.infer<typeof OnboardingTourState>;

// POST 202. A 409 uses the standard error body with the availability reason as code.
export const OnboardingGenerateAccepted = z.object({
  generation: OnboardingGeneration,
});
export type OnboardingGenerateAccepted = z.infer<typeof OnboardingGenerateAccepted>;

// ---- Eval ----
export const EvalPerTrace = z.object({
  name: z.string(),
  pass: z.boolean(),
  expected: z.unknown(),
  actual: z.unknown(),
});
export type EvalPerTrace = z.infer<typeof EvalPerTrace>;

export const EvalRun = z.object({
  recall: z.number().min(0).max(1),
  precision: z.number().min(0).max(1),
  citation_accuracy: z.number().min(0).max(1),
  traces_passed: z.number().int(),
  traces_total: z.number().int(),
  duration_ms: z.number().int(),
  cost_usd: z.number().nullable(),
  per_trace: z.array(EvalPerTrace),
});
export type EvalRun = z.infer<typeof EvalRun>;

export const EvalOwnerKind = z.enum(['skill', 'agent']);
export type EvalOwnerKind = z.infer<typeof EvalOwnerKind>;

export const EvalCase = z.object({
  id: z.string(),
  owner_kind: EvalOwnerKind,
  owner_id: z.string(),
  name: z.string(),
  input_diff: z.string(),
  input_files: z.unknown(),
  input_meta: z.unknown(),
  expected_output: z.unknown(),
  notes: z.string().nullish(),
});
export type EvalCase = z.infer<typeof EvalCase>;

// ---- Memory ----
export const MemoryScope = z.enum(['repo', 'global', 'team']);
export type MemoryScope = z.infer<typeof MemoryScope>;

export const MemoryKind = z.enum([
  'decision',
  'convention',
  'preference',
  'fact',
  'learning',
]);
export type MemoryKind = z.infer<typeof MemoryKind>;

export const MemorySource = z.object({
  pr: z.number().int().nullish(),
  context: z.string(),
});
export type MemorySource = z.infer<typeof MemorySource>;

export const MemoryItem = z.object({
  content: z.string(),
  scope: MemoryScope,
  kind: MemoryKind,
  confidence: z.number().min(0).max(1),
  sources: z.array(MemorySource),
});
export type MemoryItem = z.infer<typeof MemoryItem>;

// ---- Skills ----
export const SkillType = z.enum(['rubric', 'convention', 'security', 'custom']);
export type SkillType = z.infer<typeof SkillType>;

export const SkillSource = z.enum(['manual', 'imported_file', 'imported_url', 'extracted', 'community']);
export type SkillSource = z.infer<typeof SkillSource>;

export const Skill = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  type: SkillType,
  source: SkillSource,
  body: z.string(),
  enabled: z.boolean(),
  version: z.number().int(),
  evidence_files: z.array(z.string()).nullish(),
});
export type Skill = z.infer<typeof Skill>;

export const SkillVersion = z.object({
  version: z.number().int().positive(),
  body: z.string(),
  created_at: z.string().datetime(),
});
export type SkillVersion = z.infer<typeof SkillVersion>;

const statsCount = z.number().int().nonnegative();
const SkillMetrics = z.object({
  used_by: statsCount,
  runs_30d: statsCount,
  workspace_runs_30d: statsCount,
  findings_30d: statsCount,
  accepted_30d: statsCount,
  decided_30d: statsCount,
});

export const SkillSummary = SkillMetrics.extend({ id: z.string() });
export type SkillSummary = z.infer<typeof SkillSummary>;

export const SkillStats = SkillMetrics.extend({
  agents: z.array(z.object({ id: z.string(), name: z.string(), enabled: z.boolean() })),
  categories: z.array(z.object({ category: z.string(), count: statsCount })),
});
export type SkillStats = z.infer<typeof SkillStats>;

export const CommunitySkill = z.object({
  name: z.string(),
  repo: z.string(),
  stars: z.number().int(),
  lang: z.string(),
  desc: z.string(),
});
export type CommunitySkill = z.infer<typeof CommunitySkill>;

// ---- Conventions ----
export const ConventionStatus = z.enum(['pending', 'accepted', 'rejected']);
export type ConventionStatus = z.infer<typeof ConventionStatus>;

export const ConventionCandidate = z.object({
  id: z.string(),
  rule: z.string(),
  status: ConventionStatus,
  confidence: z.number().min(0).max(1).nullable(),
  evidence_path: z.string().nullable(),
  evidence_snippet: z.string().nullable(),
  evidence_start_line: z.number().int().positive().nullable(),
  evidence_end_line: z.number().int().positive().nullable(),
  evidence_sha: z.string().nullable(),
});
export type ConventionCandidate = z.infer<typeof ConventionCandidate>;

// ---- Agents ----
// 'openrouter' routes through the OpenAI-compatible API (OpenAIProvider with a
// custom baseURL) — used by the CI runner for cheap models (DeepSeek/GLM/MiniMax).
export const Provider = z.enum(['openai', 'anthropic', 'openrouter']);
export type Provider = z.infer<typeof Provider>;

// Review execution strategy (matches @devdigest/reviewer-core's ReviewStrategy):
//  - single-pass: send the WHOLE diff in ONE model call (default)
//  - map-reduce:  one model call PER changed file (for very large diffs)
//  - auto:        single-pass, switching to map-reduce when the diff is large
export const ReviewStrategy = z.enum(['single-pass', 'map-reduce', 'auto']);
export type ReviewStrategy = z.infer<typeof ReviewStrategy>;

// CI gate policy — when a review should BLOCK (REQUEST_CHANGES + fail the check)
// vs just comment. Deterministic from finding severities, NOT the model's verdict:
//  - never:    never block, always comment (advisory only)
//  - critical: block iff >=1 CRITICAL finding (default)
//  - warning:  block iff >=1 WARNING or CRITICAL finding
//  - any:      block iff >=1 finding of any severity
export const CiFailOn = z.enum(['never', 'critical', 'warning', 'any']);
export type CiFailOn = z.infer<typeof CiFailOn>;

export const Agent = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  provider: Provider,
  model: z.string(),
  system_prompt: z.string(),
  output_schema: z.unknown().nullish(),
  enabled: z.boolean(),
  version: z.number().int(),
  strategy: ReviewStrategy.default('single-pass'),
  ci_fail_on: CiFailOn.default('critical'),
  // Inject repo-intel context (repo skeleton + callers + rank note) into this
  // agent's review prompt. Default on; gated again by the global flag.
  repo_intel: z.boolean().default(true),
});
export type Agent = z.infer<typeof Agent>;

export const AgentListItem = Agent.extend({
  enabled_skill_count: z.number().int().nonnegative(),
  stats_7d: z.object({
    runs: z.number().int().nonnegative(),
    accept_rate: z.number().min(0).max(1).nullable(),
    avg_cost_usd: z.number().nullable(),
  }),
});
export type AgentListItem = z.infer<typeof AgentListItem>;

export const AgentSkillLink = z.object({
  agent_id: z.string(),
  skill_id: z.string(),
  order: z.number().int(),
  enabled: z.boolean(),
});
export type AgentSkillLink = z.infer<typeof AgentSkillLink>;

// The immutable config snapshot captured in `agent_versions` whenever an agent's
// config changes (everything but `enabled`). Mirrors the shape written by the
// agents repository — provider/model/prompt/output_schema/strategy/gate/repo_intel
// plus the ordered skill ids linked at snapshot time. Used for reproducibility
// (eval replays a past version) and for surfacing an agent's edit history.
export const AgentVersionConfig = z.object({
  provider: Provider,
  model: z.string(),
  system_prompt: z.string(),
  output_schema: z.unknown().nullish(),
  strategy: ReviewStrategy,
  ci_fail_on: CiFailOn,
  repo_intel: z.boolean(),
  skills: z.array(z.string()),
});
export type AgentVersionConfig = z.infer<typeof AgentVersionConfig>;

export const AgentVersion = z.object({
  agent_id: z.string(),
  version: z.number().int(),
  config: AgentVersionConfig,
  created_at: z.string(),
});
export type AgentVersion = z.infer<typeof AgentVersion>;
