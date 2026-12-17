import { sql } from 'drizzle-orm';
import { check, doublePrecision, index, pgTable, uuid, text, integer, jsonb, timestamp } from 'drizzle-orm/pg-core';
import { workspaces } from './core';
import { agents } from './agents';
import { pullRequests } from './pulls';
import type { RunSkill } from '../../modules/reviews/application/run-skill.js';

// ============================================================ Observability

export const agentRuns = pgTable('agent_runs', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id')
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  agentId: uuid('agent_id').references(() => agents.id, { onDelete: 'set null' }),
  prId: uuid('pr_id').references(() => pullRequests.id, { onDelete: 'set null' }),
  ranAt: timestamp('ran_at', { withTimezone: true }).defaultNow().notNull(),
  provider: text('provider'),
  model: text('model'),
  durationMs: integer('duration_ms'),
  tokensIn: integer('tokens_in'),
  tokensOut: integer('tokens_out'),
  costUsd: doublePrecision('cost_usd'),
  costSource: text('cost_source', { enum: ['reported', 'estimated'] }),
  status: text('status'),
  /** Failure reason when status='failed' (LLM/API error, timeout, quota, …). */
  error: text('error'),
  source: text('source', { enum: ['local', 'ci'] }).notNull().default('local'),
  findingsCount: integer('findings_count'),
  skillsUsed: jsonb('skills_used').$type<RunSkill[]>(),
  grounding: text('grounding'),
  /** Review score (0-100) for this run; null on failed/cancelled runs. */
  score: integer('score'),
  /** Findings that tripped the agent's gate (severity ≥ ciFailOn). */
  blockers: integer('blockers'),
  /** Multi-run this agent run belongs to; null for a single-agent run. */
  multiRunId: uuid('multi_run_id').references(() => multiAgentRuns.id, { onDelete: 'set null' }),
  /** Position of the agent in the multi-run request (0-based). All runs of one
   *  launch share `ran_at`, so request order needs its own column. */
  multiRunPosition: integer('multi_run_position'),
  /** When the run reached a terminal status (done, failed or cancelled). */
  finishedAt: timestamp('finished_at', { withTimezone: true }),
}, (t) => [
  index('agent_runs_ws_pr_idx').on(t.workspaceId, t.prId),
  index('agent_runs_multi_run_idx').on(t.multiRunId),
  check('agent_runs_cost_source_check', sql`${t.costSource} in ('reported', 'estimated')`),
]);

/** Cost contribution retained after the corresponding run and trace are deleted. */
export const deletedRunCosts = pgTable('deleted_run_costs', {
  runId: uuid('run_id').primaryKey(),
  workspaceId: uuid('workspace_id')
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  prId: uuid('pr_id')
    .notNull()
    .references(() => pullRequests.id, { onDelete: 'cascade' }),
  costUsd: doublePrecision('cost_usd'),
  costSource: text('cost_source', { enum: ['reported', 'estimated'] }),
}, (t) => [
  index('deleted_run_costs_ws_pr_idx').on(t.workspaceId, t.prId),
  check('deleted_run_costs_cost_source_check', sql`${t.costSource} in ('reported', 'estimated')`),
]);

/** Whole trace of one run as a SINGLE jsonb document. */
export const runTraces = pgTable('run_traces', {
  runId: uuid('run_id')
    .primaryKey()
    .references(() => agentRuns.id, { onDelete: 'cascade' }),
  trace: jsonb('trace').notNull(),
});

export const multiAgentRuns = pgTable('multi_agent_runs', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id')
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  prId: uuid('pr_id')
    .notNull()
    .references(() => pullRequests.id, { onDelete: 'cascade' }),
  ranAt: timestamp('ran_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  index('multi_agent_runs_ws_pr_ran_idx').on(t.workspaceId, t.prId, t.ranAt),
]);
