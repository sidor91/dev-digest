import { z } from 'zod';
import { Verdict, Finding } from './findings.js';
import { Conformance, Provider, CiFailOn } from './knowledge.js';

/**
 * A4 — Compose / CI / Conformance API contracts (L06).
 *
 * These EXTEND the barrel; they do not modify existing contract files. The base
 * `Conformance` lives in `knowledge.ts`; here we add the *API-facing*
 * request/response shapes (records persisted in `composed_reviews`,
 * `ci_installations`, `ci_runs`, `conformance_checks`). The eval pipeline
 * contracts live in `eval.ts`.
 */

// ===========================================================================
// Compose Review
// ===========================================================================

export const ComposeReviewInput = z.object({
  /** Finding ids to fold into the draft (optional — body may be hand-written). */
  finding_ids: z.array(z.string()).default([]),
  /** Editable markdown body. If omitted, the server composes one from findings. */
  body: z.string().nullish(),
  verdict: Verdict.default('comment'),
  /** When true, attach selected findings as inline comments (path+line+body). */
  inline_comments: z.boolean().default(false),
});
export type ComposeReviewInput = z.infer<typeof ComposeReviewInput>;
/** Caller-facing input type — `.default()` fields stay optional (web hooks). */
export type ComposeReviewInputBody = z.input<typeof ComposeReviewInput>;

/** A persisted composed review (mirrors the `composed_reviews` row). */
export const ComposedReview = z.object({
  id: z.string(),
  pr_id: z.string(),
  body: z.string(),
  verdict: Verdict.nullable(),
  posted_at: z.string().nullable(),
  github_review_id: z.string().nullable(),
});
export type ComposedReview = z.infer<typeof ComposedReview>;

/** A preview (no GitHub side-effect) of what would be posted. */
export const ComposeReviewPreview = z.object({
  body: z.string(),
  verdict: Verdict,
  inline_comments: z.array(
    z.object({ path: z.string(), line: z.number().int(), body: z.string() }),
  ),
});
export type ComposeReviewPreview = z.infer<typeof ComposeReviewPreview>;

// ===========================================================================
// Export-to-CI + CI Runs
// ===========================================================================

export const CiTarget = z.enum(['gha', 'circle', 'jenkins', 'cli']);
export type CiTarget = z.infer<typeof CiTarget>;

/** One generated file in the CI bundle (path + editable contents). */
export const CiFile = z.object({
  path: z.string(),
  contents: z.string(),
  editable: z.boolean().default(true),
});
export type CiFile = z.infer<typeof CiFile>;

/**
 * AgentManifest — the agent contract shared by the studio and the CI runner.
 *
 * The studio (`CiService.agentYaml`) WRITES this shape to
 * `.devdigest/agents/<slug>.yaml`; the agent-runner READS it. Keeping one Zod
 * schema for both ends guarantees the formats never drift. `skills` are slugs
 * resolved to `.devdigest/skills/<slug>.md`.
 */
export const AgentManifest = z.object({
  name: z.string().min(1),
  provider: Provider.default('openrouter'),
  model: z.string().min(1),
  system_prompt: z.string(),
  // Tolerate both a missing key and an explicit `null` (YAML `skills:` with no
  // value parses to null, which `.default([])` does NOT catch) — normalize both
  // to an empty array so manifests without skills validate cleanly.
  skills: z
    .array(z.string())
    .nullish()
    .transform((v) => v ?? []),
  strategy: z.enum(['auto', 'single-pass', 'map-reduce']).default('auto'),
  // CI gate policy (see CiFailOn) — when the posted review should BLOCK
  // (REQUEST_CHANGES + fail the check) vs just comment. Default: block on critical.
  ci_fail_on: CiFailOn.default('critical'),
});
export type AgentManifest = z.infer<typeof AgentManifest>;
/** Caller-facing input type — `.default()` fields stay optional. */
export type AgentManifestInput = z.input<typeof AgentManifest>;

/** Pull-request events that start the generated workflow (AC-21). */
export const CiTrigger = z.enum(['opened', 'synchronize', 'reopened']);
export type CiTrigger = z.infer<typeof CiTrigger>;

/** Where the runner posts its review (AC-22). */
export const CiPostAs = z.enum(['github_review', 'pr_comment', 'none']);
export type CiPostAs = z.infer<typeof CiPostAs>;

/** Verdict of one CI run (spec AC-41): the status shown on the CI Runs page. */
export const CiVerdict = z.enum(['running', 'passed', 'blocked', 'error']);
export type CiVerdict = z.infer<typeof CiVerdict>;

/** Alias of the verdict: the old succeeded/failed/no_findings values are replaced by it. */
export const CiRunStatus = CiVerdict;
export type CiRunStatus = CiVerdict;

/** Name of the workflow job, and so of the check shown on the pull request. */
export const CI_CHECK_NAME = 'DevDigest Review';

/** Safety rules the generated workflow must keep (AC-27). */
export const CiWorkflowRule = z.enum([
  'valid_yaml',
  'no_pull_request_target',
  'permissions',
  'pinned_actions',
  'no_expressions_in_run',
]);
export type CiWorkflowRule = z.infer<typeof CiWorkflowRule>;

export const CiWorkflowViolation = z.object({
  rule: CiWorkflowRule,
  message: z.string(),
});
export type CiWorkflowViolation = z.infer<typeof CiWorkflowViolation>;

/** Request body for `POST /agents/:id/ci/preview`. */
export const CiPreviewInput = z.object({
  repo_id: z.string().uuid(),
  triggers: z.array(CiTrigger).min(1),
  post_as: CiPostAs.default('github_review'),
});
export type CiPreviewInput = z.infer<typeof CiPreviewInput>;
/** Caller-facing input type — `.default()` fields stay optional (web hooks). */
export type CiPreviewInputBody = z.input<typeof CiPreviewInput>;

/** Request body for `POST /agents/:id/ci/export`. */
export const CiExportInput = z.object({
  repo_id: z.string().uuid(),
  target: CiTarget.default('gha'),
  /** "open_pr" opens a PR with the files; "files" returns them as a zip. */
  action: z.enum(['open_pr', 'files']).default('open_pr'),
  post_as: CiPostAs.default('github_review'),
  triggers: z.array(CiTrigger).min(1).default(['opened', 'synchronize']),
  /** The (possibly edited) workflow text; the server validates it again (AC-27). */
  workflow: z.string().max(64 * 1024),
  /** Must be true to replace another agent's installation in the same repository (AC-7). */
  confirm_replace: z.boolean().default(false),
  /** Correlates the progress stream `GET /agents/:id/ci/export/events/:operationId`. */
  operation_id: z.string().uuid().optional(),
});
export type CiExportInput = z.infer<typeof CiExportInput>;
/** Caller-facing input type — `.default()` fields stay optional (web hooks). */
export type CiExportInputBody = z.input<typeof CiExportInput>;

/** Response of `POST /agents/:id/ci/preview`: the files the export would write (AC-8, AC-19). */
export const CiPreview = z.object({
  /** Generated files without the bundled runner. */
  files: z.array(CiFile),
  /** The runner is one summary entry, not a list of files. */
  runner: z.object({
    path: z.string(),
    file_count: z.number().int(),
    total_bytes: z.number().int(),
    available: z.boolean(),
  }),
  check_name: z.string(),
  /** Another agent's installation this export would replace in the repository (AC-7). */
  replaces: z.object({ agent_id: z.string(), agent_name: z.string() }).nullable(),
});
export type CiPreview = z.infer<typeof CiPreview>;

/** A persisted CI installation (mirrors `ci_installations`) with derived display fields. */
export const CiInstallation = z.object({
  id: z.string(),
  agent_id: z.string(),
  agent_name: z.string(),
  repo_id: z.string(),
  repo: z.string(),
  target_type: CiTarget,
  /** `pending` until the install pull request is merged and a run is collected. */
  state: z.enum(['pending', 'active']),
  /** The agent config version at export, shown as `v<N>` (AC-53). */
  config_version: z.number().int(),
  /** The agent config differs from the exported manifest and skills (AC-54). */
  outdated: z.boolean(),
  ci_fail_on: CiFailOn,
  post_as: CiPostAs,
  triggers: z.array(CiTrigger),
  pr_url: z.string().nullable(),
  installed_at: z.string(),
  last_run: z
    .object({
      verdict: CiVerdict,
      ran_at: z.string(),
      github_url: z.string(),
    })
    .nullable(),
});
export type CiInstallation = z.infer<typeof CiInstallation>;

/** Response of `POST /agents/:id/ci/export` when `action` is `open_pr`. */
export const CiExport = z.object({
  installation: CiInstallation,
  files: z.array(CiFile),
  pr_url: z.string().nullable(),
});
export type CiExport = z.infer<typeof CiExport>;

/** Largest value of a Postgres `integer` column; bounds numbers read from untrusted JSON. */
const INT32_MAX = 2_147_483_647;

/**
 * Run identity written next to the result by the generated workflow
 * (`devdigest-run.json`, AC-38). Strict: the studio rejects any other key.
 */
export const CiRunMeta = z
  .object({
    commit_sha: z.string().regex(/^[0-9a-f]{40}$/),
    repository: z.string().regex(/^[^/\s]+\/[^/\s]+$/),
    pr_number: z.number().int().positive().max(INT32_MAX),
  })
  .strict();
export type CiRunMeta = z.infer<typeof CiRunMeta>;

/** A CI run row (mirrors `ci_runs`) — pulled from GitHub Actions artifacts; every row is from CI. */
export const CiRun = z.object({
  id: z.string(),
  ci_installation_id: z.string().nullable(),
  repo_id: z.string().nullable(),
  repo: z.string(),
  pr_number: z.number().int().nullable(),
  pr_title: z.string().nullable(),
  pr_url: z.string().nullable(),
  commit_sha: z.string(),
  agent_id: z.string().nullable(),
  agent: z.string(),
  verdict: CiVerdict,
  error_reason: z.string().nullable(),
  critical: z.number().int().nullable(),
  warning: z.number().int().nullable(),
  suggestion: z.number().int().nullable(),
  findings_count: z.number().int().nullable(),
  cost_usd: z.number().nullable(),
  duration_s: z.number().nullable(),
  github_url: z.string(),
  github_run_id: z.string(),
  ran_at: z.string(),
});
export type CiRun = z.infer<typeof CiRun>;

/** Result of a collection pass (`POST /agents/:id/ci/collect`, `POST /ci/runs/collect`). */
export const CiCollectResult = z.object({
  collected: z.number().int(),
  errors: z.array(z.object({ repo: z.string(), reason: z.string() })),
});
export type CiCollectResult = z.infer<typeof CiCollectResult>;

/** Response of `GET /agents/:id/ci`: stored data only (AC-51, AC-55). */
export const AgentCiOverview = z.object({
  eligible: z.boolean(),
  reason: z.enum(['provider_not_openrouter']).nullable(),
  ci_fail_on: CiFailOn,
  installations: z.array(CiInstallation),
  /** The 10 newest runs of this agent. */
  runs: z.array(CiRun),
});
export type AgentCiOverview = z.infer<typeof AgentCiOverview>;

/** A count or duration read from untrusted JSON: a non-negative integer that fits Postgres `integer`. */
const Int32Count = z.number().int().nonnegative().max(INT32_MAX);

/**
 * The artifact shape uploaded by the CI action (`devdigest-result.json`).
 * Ingested back on refresh to populate `ci_runs` (L06).
 */
export const CiResultArtifact = z.object({
  findings_count: Int32Count,
  critical: Int32Count.nullish(),
  warning: Int32Count.nullish(),
  suggestion: Int32Count.nullish(),
  cost_usd: z.number().nonnegative().finite().nullable(),
  duration_ms: Int32Count.nullish(),
  agent: z.string(),
  version: z.string().nullish(),
  pr_number: z.number().int().max(INT32_MAX).nullish(),
});
export type CiResultArtifact = z.infer<typeof CiResultArtifact>;

// ===========================================================================
// Conformance (PRD ↔ PR) — API record (the analysis shape is `Conformance`)
// ===========================================================================

/** Request body for `POST /pulls/:id/conformance`. */
export const ConformanceInput = z.object({
  /** Spec path/id to compare against; if omitted, the first available spec. */
  spec: z.string().nullish(),
  provider: z.enum(['openai', 'anthropic', 'openrouter']).nullish(),
  model: z.string().nullish(),
});
export type ConformanceInput = z.infer<typeof ConformanceInput>;

/** A persisted conformance check (mirrors `conformance_checks` + the report). */
export const ConformanceReport = z.object({
  id: z.string(),
  pr_id: z.string(),
  report: Conformance,
});
export type ConformanceReport = z.infer<typeof ConformanceReport>;

// ===========================================================================
// Hooks (Secret-Leak + Phantom-API detectors) — emit grounding-exempt findings
// ===========================================================================

export const HookKind = z.enum(['secret_leak', 'phantom']);
export type HookKind = z.infer<typeof HookKind>;

/** Result of running the built-in detectors over a PR. */
export const HookScanResult = z.object({
  pr_id: z.string(),
  review_id: z.string().nullable(),
  findings: z.array(Finding),
});
export type HookScanResult = z.infer<typeof HookScanResult>;
