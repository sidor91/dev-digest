import { z } from 'zod';

/**
 * PR Brief building blocks: Intent, Blast radius, Risks, PR History,
 * Smart Diff. Composed into PrBrief.
 */

// ---- Intent ----
export const Intent = z.object({
  intent: z.string(),
  in_scope: z.array(z.string()),
  out_of_scope: z.array(z.string()),
});
export type Intent = z.infer<typeof Intent>;

// ---- Blast radius ----
export const ChangedSymbol = z.object({
  name: z.string(),
  file: z.string(),
  kind: z.string(),
});
export type ChangedSymbol = z.infer<typeof ChangedSymbol>;

export const BlastCaller = z.object({
  name: z.string(),
  file: z.string(),
  line: z.number().int(),
});
export type BlastCaller = z.infer<typeof BlastCaller>;

export const DownstreamImpact = z.object({
  symbol: z.string(),
  callers: z.array(BlastCaller),
  endpoints_affected: z.array(z.string()),
  crons_affected: z.array(z.string()),
});
export type DownstreamImpact = z.infer<typeof DownstreamImpact>;

/** Why a blast radius map is degraded (the repo-intel degraded reasons). */
export const BlastDegradedReason = z.enum([
  'flag_off',
  'index_failed',
  'index_partial',
  'repo_too_large',
  'no_data',
]);
export type BlastDegradedReason = z.infer<typeof BlastDegradedReason>;

export const BlastRadius = z.object({
  changed_symbols: z.array(ChangedSymbol),
  downstream: z.array(DownstreamImpact),
  summary: z.string(),
  degraded: z.boolean().optional(),
  reason: BlastDegradedReason.optional(),
  /** Commit that caller line numbers refer to and that file:line links open. */
  link_sha: z.string().optional(),
});
export type BlastRadius = z.infer<typeof BlastRadius>;

// ---- Risks ----
export const RiskSeverity = z.enum(['high', 'medium', 'low']);
export type RiskSeverity = z.infer<typeof RiskSeverity>;

export const Risk = z.object({
  kind: z.string(),
  title: z.string(),
  explanation: z.string(),
  severity: RiskSeverity,
  file_refs: z.array(z.string()),
});
export type Risk = z.infer<typeof Risk>;

export const Risks = z.object({
  risks: z.array(Risk),
});
export type Risks = z.infer<typeof Risks>;

// ---- PR History ----
export const PrHistoryItem = z.object({
  pr_number: z.number().int(),
  title: z.string(),
  merged_at: z.string(),
  author: z.string(),
  files_overlap: z.array(z.string()),
  notes: z.string(),
});
export type PrHistoryItem = z.infer<typeof PrHistoryItem>;

export const PrHistory = z.object({
  history: z.array(PrHistoryItem),
});
export type PrHistory = z.infer<typeof PrHistory>;

// ---- Smart Diff ----
export const SmartDiffRole = z.enum(['core', 'tests', 'wiring', 'docs', 'boilerplate']);
export type SmartDiffRole = z.infer<typeof SmartDiffRole>;

export const SmartDiffFile = z.object({
  path: z.string(),
  pseudocode_summary: z.string().nullish(),
  additions: z.number().int(),
  deletions: z.number().int(),
  finding_lines: z.array(z.number().int()),
});
export type SmartDiffFile = z.infer<typeof SmartDiffFile>;

export const SmartDiffGroup = z.object({
  role: SmartDiffRole,
  files: z.array(SmartDiffFile),
});
export type SmartDiffGroup = z.infer<typeof SmartDiffGroup>;

export const ProposedSplit = z.object({
  name: z.string(),
  files: z.array(z.string()),
});
export type ProposedSplit = z.infer<typeof ProposedSplit>;

export const SmartDiff = z.object({
  groups: z.array(SmartDiffGroup),
  split_suggestion: z.object({
    too_big: z.boolean(),
    total_lines: z.number().int(),
    proposed_splits: z.array(ProposedSplit),
  }),
});
export type SmartDiff = z.infer<typeof SmartDiff>;

// ---- Composed PR Brief (pr_brief.json) ----

/** One place to start reading: a changed file and a line in it. */
export const ReviewFocusItem = z.object({
  file: z.string(),
  line: z.number().int().min(1),
  reason: z.string(),
});
export type ReviewFocusItem = z.infer<typeof ReviewFocusItem>;

/** Fixed inputs of a brief. `documents` names the set of attached documents. */
export const BriefFactInput = z.enum([
  'intent',
  'diff_stats',
  'blast_radius',
  'description',
  'linked_issue',
  'findings',
  'documents',
]);
export type BriefFactInput = z.infer<typeof BriefFactInput>;

const DOCUMENT_INPUT_PREFIX = 'document:';
/** One attached project document, named by its path: `document:<path>`. */
export const BriefDocumentInput = z
  .string()
  .refine(
    (v): v is `document:${string}` =>
      v.startsWith(DOCUMENT_INPUT_PREFIX) && v.length > DOCUMENT_INPUT_PREFIX.length,
    { message: 'Expected document:<path>' },
  );
export type BriefDocumentInput = z.infer<typeof BriefDocumentInput>;

export const BriefInputName = z.union([BriefFactInput, BriefDocumentInput]);
export type BriefInputName = z.infer<typeof BriefInputName>;

export const BriefMissingBasicReason = z.enum(['not_generated', 'unavailable', 'none', 'over_budget']);
export type BriefMissingBasicReason = z.infer<typeof BriefMissingBasicReason>;

const DEGRADED_REASON_PREFIX = 'degraded:';
/** A blast radius given to the model in degraded form: `degraded:<BlastDegradedReason>`. */
export const BriefDegradedReason = z
  .string()
  .refine(
    (v): v is `degraded:${BlastDegradedReason}` =>
      v.startsWith(DEGRADED_REASON_PREFIX) &&
      BlastDegradedReason.safeParse(v.slice(DEGRADED_REASON_PREFIX.length)).success,
    { message: 'Expected degraded:<blast degraded reason>' },
  );
export type BriefDegradedReason = z.infer<typeof BriefDegradedReason>;

export const BriefMissingReason = z.union([BriefMissingBasicReason, BriefDegradedReason]);
export type BriefMissingReason = z.infer<typeof BriefMissingReason>;

/** Which inputs the brief was written from (`cut` when shortened to fit) and which it lacked. */
export const BriefInputs = z.object({
  used: z.array(z.object({ input: BriefInputName, cut: z.boolean() })),
  missing: z.array(z.object({ input: BriefInputName, reason: BriefMissingReason })),
});
export type BriefInputs = z.infer<typeof BriefInputs>;

/**
 * The stored and served PR Brief. `intent` and `blast` are the snapshots given
 * to the model, or null when that input was missing.
 */
export const PrBrief = z.object({
  summary: z.string(),
  risks: Risks,
  review_focus: z.array(ReviewFocusItem),
  intent: Intent.nullable(),
  blast: BlastRadius.nullable(),
  history: PrHistory,
  inputs: BriefInputs,
  head_sha: z.string(),
  generated_at: z.string().datetime(),
  model: z.string(),
  tokens_in: z.number().int().min(0),
  tokens_out: z.number().int().min(0),
  cost_usd: z.number().min(0).nullable(),
});
export type PrBrief = z.infer<typeof PrBrief>;

/** GET and POST /pulls/:id/brief response. */
export const PrBriefState = z.object({
  brief: PrBrief.nullable(),
  out_of_date: z.boolean(),
  generating: z.boolean(),
});
export type PrBriefState = z.infer<typeof PrBriefState>;

/** Error codes of a failed or refused brief generation (API error envelope `code`). */
export const BriefErrorCode = z.enum([
  'missing_api_key',
  'provider_error',
  'timeout',
  'invalid_output',
  'internal',
  'already_generating',
]);
export type BriefErrorCode = z.infer<typeof BriefErrorCode>;
