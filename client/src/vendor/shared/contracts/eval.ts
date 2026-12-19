import { z } from 'zod';

/**
 * Eval pipeline contracts (SPEC-2026-12-13-eval-pipeline, "Contracts").
 *
 * This file is byte-identical in `server/src/vendor/shared/contracts/` and
 * `client/src/vendor/shared/contracts/`; `server/test/eval-contracts.test.ts`
 * fails when the copies differ. It imports only `zod`, so the client can load
 * its runtime schemas from `@devdigest/shared/contracts/eval` (the Next.js
 * bundler does not resolve the `.js` imports between contract files). The
 * enums and the finding shape it needs are therefore defined here.
 */

// ---- Findings (mirror of `Finding` in findings.ts) ----

const EvalSeverity = z.enum(['CRITICAL', 'WARNING', 'SUGGESTION']);
const EvalTrifectaComponent = z.enum(['private_data_access', 'untrusted_input', 'exfil_path']);

/**
 * The review `Finding` shape, repeated so this file needs only `zod`. The
 * contract test checks that it accepts and rejects what `Finding` does.
 */
export const EvalFinding = z.object({
  id: z.string(),
  severity: EvalSeverity,
  category: z.enum(['bug', 'security', 'perf', 'style', 'test']),
  title: z.string(),
  file: z.string(),
  start_line: z.number().int(),
  end_line: z.number().int(),
  rationale: z.string(),
  suggestion: z.string().nullish(),
  confidence: z.number().min(0).max(1),
  kind: z.enum(['finding', 'secret_leak', 'lethal_trifecta', 'phantom', 'hook']).nullish(),
  trifecta_components: z.array(EvalTrifectaComponent).nullish(),
  evidence: z
    .array(z.object({ component: EvalTrifectaComponent, file: z.string(), line: z.number().int() }))
    .nullish(),
});
export type EvalFinding = z.infer<typeof EvalFinding>;

// ---- Expectations and cases ----

const expectationFields = z.object({
  kind: z.enum(['must_find', 'must_not_flag']),
  file: z.string(),
  start_line: z.number().int().min(1),
  end_line: z.number().int(),
  // Display only: scoring ignores them.
  severity: EvalSeverity.nullish(),
  category: z.string().nullish(),
  title: z.string().nullish(),
});

/** Adds the "end line is not before the start line" rule, reported on `end_line`. */
function withOrderedLines<T extends z.ZodType<{ start_line: number; end_line: number }>>(
  schema: T,
): z.ZodEffects<T, z.output<T>, z.input<T>> {
  // The explicit return type keeps every field of `T`: inferred from
  // `superRefine` alone, the output would be the constraint's two line fields.
  return schema.superRefine((value, ctx) => {
    if (value.end_line < value.start_line) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['end_line'],
        message: 'end_line must not be before start_line',
      });
    }
  });
}

export const EvalExpectation = withOrderedLines(expectationFields);
export type EvalExpectation = z.infer<typeof EvalExpectation>;

const caseInputFields = {
  name: z.string().min(1).max(120),
  pr_title: z.string(),
  pr_description: z.string(),
  expectations: z.array(EvalExpectation),
  expect_no_findings: z.boolean(),
  notes: z.string().nullish(),
  source_finding_id: z.string().nullish(),
};

/** Body of a case save and of a trial run of unsaved editor content. */
export const EvalCaseInput = z.object({ ...caseInputFields, input_diff: z.string().min(1) });
export type EvalCaseInput = z.infer<typeof EvalCaseInput>;

export const EvalCase = EvalCaseInput.extend({
  id: z.string(),
  agent_id: z.string(),
  source: z.object({ finding_id: z.string(), pr_id: z.string() }).nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type EvalCase = z.infer<typeof EvalCase>;

export const EvalCaseListItem = EvalCase.extend({
  latest_result: z.enum(['passed', 'failed', 'errored', 'not_run']),
});
export type EvalCaseListItem = z.infer<typeof EvalCaseListItem>;

export const EvalCaseDraftWarning = z.enum(['file_not_in_diff', 'lines_outside_hunks', 'diff_unavailable']);
export type EvalCaseDraftWarning = z.infer<typeof EvalCaseDraftWarning>;

/**
 * Pre-filled editor content from a finding; nothing is saved. The diff may be
 * empty when no diff of the finding's file is available (AC-8), so the draft
 * case does not apply the non-empty diff rule of `EvalCaseInput`.
 */
export const EvalCaseDraft = z.object({
  agent_id: z.string(),
  case: z.object({ ...caseInputFields, input_diff: z.string() }),
  warnings: z.array(EvalCaseDraftWarning),
  existing_cases: z.array(z.object({ id: z.string(), name: z.string() })),
});
export type EvalCaseDraft = z.infer<typeof EvalCaseDraft>;

// ---- Runs and results ----

const count = z.number().int().nonnegative();
const rate = z.number().min(0).max(1).nullable();
const trialCount = z.number().int().min(1).max(5);

export const EvalRunEstimate = z.object({
  trials: trialCount,
  reviews: count,
  estimated_cost_usd: z.number().nullable(),
  estimate_partial: z.boolean(),
});
export type EvalRunEstimate = z.infer<typeof EvalRunEstimate>;

/** Shown as the label "v<number> · ds-<first 6 characters of the fingerprint>". */
export const EvalDatasetVersion = z.object({
  number: z.number().int().min(1),
  fingerprint: z.string(),
});
export type EvalDatasetVersion = z.infer<typeof EvalDatasetVersion>;

/** The agent configuration a run was started with; `skills` are in link order. */
export const EvalRunConfig = z.object({
  agent_version: z.number().int(),
  provider: z.enum(['openai', 'anthropic', 'openrouter']),
  model: z.string(),
  system_prompt: z.string(),
  strategy: z.enum(['single-pass', 'map-reduce', 'auto']),
  skills: z.array(z.object({ id: z.string(), name: z.string(), version: z.number().int() })),
});
export type EvalRunConfig = z.infer<typeof EvalRunConfig>;

/** Rates are null when their denominator is 0. */
export const EvalRunMetrics = z.object({
  recall: rate,
  precision: rate,
  grounding_pass_rate: rate,
  invalid_citations: count,
  case_trials_passed: count,
  case_trials_scored: count,
  case_trials_errored: count,
});
export type EvalRunMetrics = z.infer<typeof EvalRunMetrics>;

export const EvalRunStatus = z.enum(['queued', 'running', 'succeeded', 'failed']);
export type EvalRunStatus = z.infer<typeof EvalRunStatus>;

export const EvalRun = z.object({
  id: z.string(),
  agent_id: z.string(),
  agent_name: z.string(),
  status: EvalRunStatus,
  failure_reason: z.string().nullable(),
  trials: trialCount,
  dataset_version: EvalDatasetVersion,
  case_count: count,
  scoring_rule_version: z.string(),
  config: EvalRunConfig,
  // The asterisk of AC-47: skills changed while the agent version stayed the same.
  skills_changed_since_same_version: z.boolean(),
  metrics: EvalRunMetrics,
  progress: z.object({ done: count, total: count }),
  cost_usd: z.number().nullable(),
  cost_partial: z.boolean(),
  started_at: z.string(),
  finished_at: z.string().nullable(),
  duration_ms: count.nullable(),
});
export type EvalRun = z.infer<typeof EvalRun>;

export const EvalExpectationOutcome = z.enum(['found', 'missed', 'hit', 'not_hit']);
export type EvalExpectationOutcome = z.infer<typeof EvalExpectationOutcome>;

/** One case-trial of a run, or the result of a trial run (`trial` 1, nothing stored). */
export const EvalCaseResult = z.object({
  case_id: z.string().nullable(),
  case_name: z.string(),
  case_deleted: z.boolean(),
  trial: z.number().int().min(1),
  status: z.enum(['scored', 'errored']),
  error: z.string().nullable(),
  expectations: z.array(withOrderedLines(expectationFields.extend({ outcome: EvalExpectationOutcome }))),
  kept_findings: z.array(EvalFinding),
  dropped_findings: z.array(z.object({ finding: EvalFinding, reason: z.string() })),
  pass: z.boolean().nullable(),
  cost_usd: z.number().nullable(),
  duration_ms: count,
});
export type EvalCaseResult = z.infer<typeof EvalCaseResult>;

export const EvalRunDetail = EvalRun.extend({ results: z.array(EvalCaseResult) });
export type EvalRunDetail = z.infer<typeof EvalRunDetail>;

// ---- Comparison ----

const caseTally = z.object({ passed: count, trials: count });
const promoteState = z.enum(['available', 'already_current', 'skill_missing']);

/** Two runs of one agent; `base` started earlier. Deltas are head minus base. */
export const EvalComparison = z.object({
  base: EvalRun,
  head: EvalRun,
  same_dataset: z.boolean(),
  same_scoring_rule: z.boolean(),
  deltas: z.object({
    recall: z.number().nullable(),
    precision: z.number().nullable(),
    grounding_pass_rate: z.number().nullable(),
    invalid_citations: z.number().int(),
    cost_usd: z.number().nullable(),
  }),
  skills_changed: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      base_version: z.number().int().nullable(),
      head_version: z.number().int().nullable(),
      base_position: z.number().int().nullable(),
      head_position: z.number().int().nullable(),
    }),
  ),
  // `base` is null for a case only in head, `head` for a case only in base.
  case_changes: z.array(
    z.object({
      case_id: z.string(),
      case_name: z.string(),
      base: caseTally.nullable(),
      head: caseTally.nullable(),
    }),
  ),
  promote: z.object({ base: promoteState, head: promoteState }),
});
export type EvalComparison = z.infer<typeof EvalComparison>;

// ---- Trends and dashboards ----

export const EvalTrendPoint = z.object({
  run_id: z.string(),
  started_at: z.string(),
  recall: rate,
  precision: rate,
  grounding_pass_rate: rate,
  dataset_version: EvalDatasetVersion,
  scoring_rule_version: z.string(),
  model: z.string(),
  agent_version: z.number().int(),
  skills_changed_since_same_version: z.boolean(),
  cost_usd: z.number().nullable(),
  /** True when some case-trial cost of the run is unknown, so `cost_usd` is a lower bound (AC-43). */
  cost_partial: z.boolean(),
  trials: trialCount,
});
export type EvalTrendPoint = z.infer<typeof EvalTrendPoint>;

export const EvalDashboardAlert = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('drop'),
    drops: z.array(
      z.object({ metric: z.enum(['recall', 'precision', 'grounding_pass_rate']), points: z.number() }),
    ),
    agent_version: z.number().int(),
  }),
  z.object({ kind: z.literal('failed'), reason: z.string() }),
]);
export type EvalDashboardAlert = z.infer<typeof EvalDashboardAlert>;

export const EvalAgentDashboard = z.object({
  agent_id: z.string(),
  period_days: z.number().int().min(1),
  latest: EvalRun.nullable(),
  previous_comparable: EvalRun.nullable(),
  alert: EvalDashboardAlert.nullable(),
  trend: z.array(EvalTrendPoint),
  runs: z.array(EvalRun),
});
export type EvalAgentDashboard = z.infer<typeof EvalAgentDashboard>;

export const EvalDashboardOverview = z.object({
  period_days: z.number().int().min(1),
  agents: z.array(
    z.object({
      agent_id: z.string(),
      name: z.string(),
      model: z.string(),
      enabled: z.boolean(),
      /** The newest run of any status; the row's status comes from it. */
      latest: EvalRun.nullable(),
      /** The newest succeeded run; the row's metrics come from it. Null without one. */
      latest_finished: EvalRun.nullable(),
      recall_trend: z.array(z.number().nullable()),
    }),
  ),
  recent_runs: z.array(EvalRun),
});
export type EvalDashboardOverview = z.infer<typeof EvalDashboardOverview>;

// ---- Request and response bodies ----

/** Body of `POST /agents/:id/eval-runs`; the server uses 1 trial when absent. */
export const EvalRunStartInput = z.object({ trials: trialCount.optional() });
export type EvalRunStartInput = z.infer<typeof EvalRunStartInput>;

/** Body of `POST /eval-runs/all`. */
export const EvalRunAllInput = EvalRunStartInput;
export type EvalRunAllInput = z.infer<typeof EvalRunAllInput>;

/** 202 body of `POST /eval-runs/all`. */
export const EvalRunAllResponse = z.object({
  started: z.array(EvalRun),
  skipped: z.array(
    z.object({
      agent_id: z.string(),
      agent_name: z.string(),
      reason: z.enum(['disabled', 'no_cases', 'run_active']),
    }),
  ),
});
export type EvalRunAllResponse = z.infer<typeof EvalRunAllResponse>;
