import { z } from 'zod';
import { IntentTrace, ModelCall } from './intent.js';
import { Severity } from './findings.js';

/**
 * Run trace. The ENTIRE trace of one run is persisted as a SINGLE
 * jsonb document in `run_traces` (not per-row). Live events stream via SSE
 * during the run; the full log is written once on completion.
 */

export const RunEventKind = z.enum(['info', 'tool', 'result', 'error']);
export type RunEventKind = z.infer<typeof RunEventKind>;

/** A single live-log line. `t` = elapsed timestamp string (e.g. "00.31"). */
export const RunLogLine = z.object({
  t: z.string(),
  kind: RunEventKind,
  msg: z.string(),
});
export type RunLogLine = z.infer<typeof RunLogLine>;

/** SSE payload streamed on `/runs/:id/events`. */
export const RunEvent = z.object({
  runId: z.string(),
  seq: z.number().int(),
  kind: RunEventKind,
  msg: z.string(),
  t: z.string(),
  data: z.unknown().optional(),
});
export type RunEvent = z.infer<typeof RunEvent>;

export const ToolCall = z.object({
  tool: z.string(),
  args: z.string(),
  meta: z.string().nullish(),
  ms: z.number().int(),
});
export type ToolCall = z.infer<typeof ToolCall>;

export const PromptAssembly = z.object({
  system: z.string(),
  skills: z.string().nullish(),
  /** Estimated tokens for one assembled Skills block, including its heading. */
  skills_tokens: z.number().int().nonnegative().optional(),
  memory: z.string().nullish(),
  specs: z.string().nullish(),
  /** Callers-of-changed-symbols digest (T1.3); null when absent. */
  callers: z.string().nullish(),
  /** Repo skeleton / map (T3); null when absent. Enables per-slot token
      attribution in the run trace. */
  repo_map: z.string().nullish(),
  /** PR author's description/body (truncated); null when absent. */
  pr_description: z.string().nullish(),
  user: z.string(),
});
export type PromptAssembly = z.infer<typeof PromptAssembly>;

export const MemoryPulled = z.object({
  pr: z.number().int().nullish(),
  text: z.string(),
});
export type MemoryPulled = z.infer<typeof MemoryPulled>;

export const RunStats = z.object({
  duration_ms: z.number().int(),
  tokens_in: z.number().int(),
  tokens_out: z.number().int(),
  cost_usd: z.number().nonnegative().nullish(),
  cost_source: z.enum(['reported', 'estimated']).nullish(),
  findings: z.number().int(),
  grounding: z.string(),
});
export type RunStats = z.infer<typeof RunStats>;

/** Outcome of one attached project context document in a run. */
export const ProjectContextDocumentStatus = z.enum(['read', 'missing', 'unreadable', 'over_limit']);
export type ProjectContextDocumentStatus = z.infer<typeof ProjectContextDocumentStatus>;

/** Where a document was read: the PR head commit or the local working copy. */
export const ProjectContextDocumentVersion = z.enum(['head', 'working_copy']);
export type ProjectContextDocumentVersion = z.infer<typeof ProjectContextDocumentVersion>;

/** Who attached a document: the agent itself or one of its enabled skills. */
export const ProjectContextOrigin = z.union([
  z.literal('agent'),
  z.object({ skill_id: z.string(), skill_name: z.string() }),
]);
export type ProjectContextOrigin = z.infer<typeof ProjectContextOrigin>;

/** One considered document, in combined attachment order. */
export const ProjectContextDocumentRecord = z.object({
  path: z.string(),
  origin: ProjectContextOrigin,
  status: ProjectContextDocumentStatus,
  /** Null when the document was found in neither version. */
  version: ProjectContextDocumentVersion.nullable(),
  /**
   * Raw token count of the document text; null when it could not be read, and
   * for an over_limit document skipped without counting its tokens.
   */
  tokens: z.number().int().nonnegative().nullable(),
  /** The exact wrapped segment sent for an included document; null otherwise. */
  text: z.string().nullable(),
});
export type ProjectContextDocumentRecord = z.infer<typeof ProjectContextDocumentRecord>;

/** Per-run project context records. Absent on traces saved before the feature. */
export const ProjectContextTrace = z.object({
  limit_tokens: z.number().int().positive(),
  /** Sum of the included documents' tokens. */
  total_tokens: z.number().int().nonnegative(),
  documents: z.array(ProjectContextDocumentRecord),
});
export type ProjectContextTrace = z.infer<typeof ProjectContextTrace>;

/** The engine filter that removed a finding the model returned. */
export const RemovedFindingFilter = z.enum(['grounding', 'out_of_scope', 'repeated_critical']);
export type RemovedFindingFilter = z.infer<typeof RemovedFindingFilter>;

/** A finding the review engine removed before saving, under the first filter that removed it. */
export const RemovedFinding = z.object({
  filter: RemovedFindingFilter,
  file: z.string(),
  start_line: z.number().int(),
  end_line: z.number().int(),
  title: z.string(),
  severity: Severity,
  /** The gate's reason, the out-of-scope reason, or the repeated critical finding's title. */
  reason: z.string(),
});
export type RemovedFinding = z.infer<typeof RemovedFinding>;

/** The single-document trace stored in `run_traces.trace`. */
export const RunTrace = z.object({
  config: z.object({
    agent: z.string(),
    version: z.string().nullish(),
    provider: z.string().nullish(),
    model: z.string(),
    pr: z.number().int().nullish(),
    source: z.enum(['local', 'ci']).default('local'),
    skills: z.array(z.object({
      id: z.string(),
      name: z.string(),
      version: z.number().int(),
    })).optional(),
  }),
  stats: RunStats,
  intent: IntentTrace.optional(),
  model_calls: z.array(ModelCall).optional(),
  prompt_assembly: PromptAssembly,
  tool_calls: z.array(ToolCall),
  raw_output: z.string(),
  memory_pulled: z.array(MemoryPulled),
  /** Paths of the included project context documents, in prompt order. */
  specs_read: z.array(z.string()),
  project_context: ProjectContextTrace.optional(),
  /** Findings the engine removed. Absent on traces saved before the feature. */
  removed_findings: z.array(RemovedFinding).optional(),
  log: z.array(RunLogLine),
});
export type RunTrace = z.infer<typeof RunTrace>;

/**
 * One row of a PR's run history (every agent_runs row, any status). Surfaced on
 * the PR page so runs — including FAILED ones with their error — survive reload.
 */
export const RunSummary = z.object({
  run_id: z.string(),
  agent_id: z.string().nullable(),
  agent_name: z.string().nullable(),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  status: z.string().nullable(), // queued | running | done | failed | cancelled
  error: z.string().nullable(),
  duration_ms: z.number().int().nullable(),
  tokens_in: z.number().int().nullable(),
  tokens_out: z.number().int().nullable(),
  cost_usd: z.number().nonnegative().nullish(),
  cost_source: z.enum(['reported', 'estimated']).nullish(),
  findings_count: z.number().int().nullable(),
  grounding: z.string().nullable(),
  ran_at: z.string().nullable(),
  // Review outcome, denormalized onto the run row at completion (the timeline
  // has no FK to the review). score = the review's 0-100 score; blockers =
  // findings that trip the agent's gate. Null on failed/cancelled runs.
  score: z.number().int().nullable(),
  blockers: z.number().int().nullable(),
});
export type RunSummary = z.infer<typeof RunSummary>;
