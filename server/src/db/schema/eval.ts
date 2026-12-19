import { sql } from 'drizzle-orm';
import {
  pgTable,
  uuid,
  text,
  integer,
  boolean,
  jsonb,
  timestamp,
  doublePrecision,
  check,
  uniqueIndex,
  index,
} from 'drizzle-orm/pg-core';
import { now } from './_shared';
import { workspaces } from './core';
import { pullRequests } from './pulls';
import { agents } from './agents';
import { findings } from './reviews';

// ============================================================ Eval / Conformance / Compose
//
// Eval pipeline storage (SPEC-2026-12-13-eval-pipeline, migration 0023). Every
// table is scoped to a workspace, `eval_run_results` through its run. JSON
// columns hold the shared eval contract shapes; their CHECKs guarantee only the
// JSON type, so readers parse them with the contracts.

export const EVAL_RUN_STATUSES = ['queued', 'running', 'succeeded', 'failed'] as const;
export const EVAL_RESULT_STATUSES = ['scored', 'errored'] as const;

/** `'a', 'b'` for a CHECK on a text enum: Drizzle's `text` enum narrows types only. */
const sqlList = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(', '));

/** A reviewer agent's eval case: a diff with the findings it must and must not produce. */
export const evalCases = pgTable('eval_cases', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id')
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  agentId: uuid('agent_id')
    .notNull()
    .references(() => agents.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  inputDiff: text('input_diff').notNull(),
  prTitle: text('pr_title').notNull(),
  prDescription: text('pr_description').notNull(),
  // `EvalExpectation[]`; the CHECK guarantees only a JSON array, so readers parse it.
  expectations: jsonb('expectations').notNull(),
  expectNoFindings: boolean('expect_no_findings').notNull().default(false),
  notes: text('notes'),
  // A case outlives the finding and the pull request it was made from (AC-5).
  sourceFindingId: uuid('source_finding_id').references(() => findings.id, { onDelete: 'set null' }),
  sourcePrId: uuid('source_pr_id').references(() => pullRequests.id, { onDelete: 'set null' }),
  seedKey: text('seed_key'),
  createdAt: now(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  check('eval_cases_expectations_array_check', sql`jsonb_typeof(${t.expectations}) = 'array'`),
  // Case names are unique per agent without letter case (AC-15).
  uniqueIndex('eval_cases_agent_name_lower_uq').on(t.agentId, sql`lower(${t.name})`),
  uniqueIndex('eval_cases_agent_seed_key_uq')
    .on(t.agentId, t.seedKey)
    .where(sql`${t.seedKey} is not null`),
  index('eval_cases_source_finding_idx').on(t.sourceFindingId),
  index('eval_cases_source_pr_idx').on(t.sourcePrId),
]);

/** One run of an agent over copies of all its cases, with the copied configuration and the metrics. */
export const evalRuns = pgTable('eval_runs', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id')
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  agentId: uuid('agent_id')
    .notNull()
    .references(() => agents.id, { onDelete: 'cascade' }),
  status: text('status', { enum: EVAL_RUN_STATUSES }).notNull().default('queued'),
  failureReason: text('failure_reason'),
  trials: integer('trials').notNull().default(1),
  datasetNumber: integer('dataset_number').notNull(),
  datasetFingerprint: text('dataset_fingerprint').notNull(),
  caseCount: integer('case_count').notNull(),
  scoringRuleVersion: text('scoring_rule_version').notNull(),
  // The agent configuration copied at the start, with the full skill texts.
  config: jsonb('config').notNull(),
  // The frozen copies of the agent's cases, each with its saved id.
  cases: jsonb('cases').notNull(),
  recall: doublePrecision('recall'),
  precision: doublePrecision('precision'),
  groundingPassRate: doublePrecision('grounding_pass_rate'),
  invalidCitations: integer('invalid_citations').notNull().default(0),
  caseTrialsPassed: integer('case_trials_passed').notNull().default(0),
  caseTrialsScored: integer('case_trials_scored').notNull().default(0),
  caseTrialsErrored: integer('case_trials_errored').notNull().default(0),
  progressDone: integer('progress_done').notNull().default(0),
  progressTotal: integer('progress_total').notNull().default(0),
  costUsd: doublePrecision('cost_usd'),
  costPartial: boolean('cost_partial').notNull().default(false),
  startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  durationMs: integer('duration_ms'),
}, (t) => [
  check('eval_runs_status_check', sql`${t.status} in (${sqlList(EVAL_RUN_STATUSES)})`),
  check('eval_runs_trials_check', sql`${t.trials} between 1 and 5`),
  check('eval_runs_config_object_check', sql`jsonb_typeof(${t.config}) = 'object'`),
  check('eval_runs_cases_array_check', sql`jsonb_typeof(${t.cases}) = 'array'`),
  // At most one queued or running run per agent (AC-29).
  uniqueIndex('eval_runs_one_active_per_agent_uq')
    .on(t.agentId)
    .where(sql`${t.status} in ('queued', 'running')`),
  index('eval_runs_agent_started_idx').on(t.agentId, t.startedAt),
  index('eval_runs_workspace_started_idx').on(t.workspaceId, t.startedAt),
]);

/** One case-trial of a run. */
export const evalRunResults = pgTable('eval_run_results', {
  id: uuid('id').primaryKey().defaultRandom(),
  runId: uuid('run_id')
    .notNull()
    .references(() => evalRuns.id, { onDelete: 'cascade' }),
  // No foreign key: a deleted case keeps its results and its id for comparison.
  caseId: uuid('case_id').notNull(),
  caseName: text('case_name').notNull(),
  trial: integer('trial').notNull(),
  status: text('status', { enum: EVAL_RESULT_STATUSES }).notNull(),
  error: text('error'),
  // Each expectation with its outcome (found, missed, hit, not_hit).
  expectations: jsonb('expectations').notNull(),
  keptFindings: jsonb('kept_findings').notNull(),
  droppedFindings: jsonb('dropped_findings').notNull(),
  // Null for an errored case-trial.
  pass: boolean('pass'),
  costUsd: doublePrecision('cost_usd'),
  durationMs: integer('duration_ms').notNull(),
  createdAt: now(),
}, (t) => [
  check('eval_run_results_status_check', sql`${t.status} in (${sqlList(EVAL_RESULT_STATUSES)})`),
  check('eval_run_results_expectations_array_check', sql`jsonb_typeof(${t.expectations}) = 'array'`),
  check('eval_run_results_kept_findings_array_check', sql`jsonb_typeof(${t.keptFindings}) = 'array'`),
  check('eval_run_results_dropped_findings_array_check', sql`jsonb_typeof(${t.droppedFindings}) = 'array'`),
  uniqueIndex('eval_run_results_run_case_trial_uq').on(t.runId, t.caseId, t.trial),
]);

/** The per-agent number of each case-content fingerprint an agent has run (AC-45). */
export const evalDatasetVersions = pgTable('eval_dataset_versions', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id')
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  agentId: uuid('agent_id')
    .notNull()
    .references(() => agents.id, { onDelete: 'cascade' }),
  fingerprint: text('fingerprint').notNull(),
  number: integer('number').notNull(),
  createdAt: now(),
}, (t) => [
  // A fingerprint keeps its number, and a number names one fingerprint (AC-45).
  uniqueIndex('eval_dataset_versions_agent_fingerprint_uq').on(t.agentId, t.fingerprint),
  uniqueIndex('eval_dataset_versions_agent_number_uq').on(t.agentId, t.number),
]);

/**
 * The agents the demo eval case set was applied to, once each (AC-19, AC-69).
 * The seed adds the set only for an agent without a row here and writes the
 * row in the same transaction, so cases the user deleted never come back.
 * Migration 0024 backfills the agents that already had a seeded case or a run.
 */
export const evalCaseSeeds = pgTable('eval_case_seeds', {
  agentId: uuid('agent_id')
    .primaryKey()
    .references(() => agents.id, { onDelete: 'cascade' }),
  workspaceId: uuid('workspace_id')
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  appliedAt: timestamp('applied_at', { withTimezone: true }).defaultNow().notNull(),
});

export const conformanceChecks = pgTable('conformance_checks', {
  id: uuid('id').primaryKey().defaultRandom(),
  prId: uuid('pr_id')
    .notNull()
    .references(() => pullRequests.id, { onDelete: 'cascade' }),
  specId: text('spec_id').notNull(),
  completenessPct: doublePrecision('completeness_pct'),
  items: jsonb('items'),
});

export const composedReviews = pgTable('composed_reviews', {
  id: uuid('id').primaryKey().defaultRandom(),
  prId: uuid('pr_id')
    .notNull()
    .references(() => pullRequests.id, { onDelete: 'cascade' }),
  body: text('body').notNull(),
  verdict: text('verdict'),
  postedAt: timestamp('posted_at', { withTimezone: true }),
  githubReviewId: text('github_review_id'),
});
