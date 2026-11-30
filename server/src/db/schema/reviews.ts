import { sql } from 'drizzle-orm';
import { pgTable, uuid, text, integer, jsonb, timestamp, doublePrecision, check, index, primaryKey } from 'drizzle-orm/pg-core';
import { now } from './_shared';
import { workspaces } from './core';
import { pullRequests } from './pulls';
import type { IntentConfidence, IntentSource, IntentStatus } from '../../modules/reviews/domain/intent.js';

// ============================================================ Review & findings

export const reviews = pgTable('reviews', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id')
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  prId: uuid('pr_id')
    .notNull()
    .references(() => pullRequests.id, { onDelete: 'cascade' }),
  agentId: uuid('agent_id'),
  /** The agent_run that produced this review (links the timeline run ↔ review). */
  runId: uuid('run_id'),
  kind: text('kind', { enum: ['summary', 'review'] }).notNull(),
  verdict: text('verdict'),
  summary: text('summary'),
  score: integer('score'),
  model: text('model'),
  createdAt: now(),
});

export const findings = pgTable('findings', {
  id: uuid('id').primaryKey().defaultRandom(),
  reviewId: uuid('review_id')
    .notNull()
    .references(() => reviews.id, { onDelete: 'cascade' }),
  file: text('file').notNull(),
  startLine: integer('start_line').notNull(),
  endLine: integer('end_line').notNull(),
  severity: text('severity').notNull(),
  category: text('category').notNull(),
  title: text('title').notNull(),
  rationale: text('rationale').notNull(),
  suggestion: text('suggestion'),
  confidence: doublePrecision('confidence').notNull(),
  kind: text('kind').notNull().default('finding'),
  trifectaComponents: jsonb('trifecta_components').$type<string[]>(),
  acceptedAt: timestamp('accepted_at', { withTimezone: true }),
  dismissedAt: timestamp('dismissed_at', { withTimezone: true }),
});

export const prIntent = pgTable('pr_intent', {
  prId: uuid('pr_id')
    .primaryKey()
    .references(() => pullRequests.id, { onDelete: 'cascade' }),
  intent: text('intent'),
  inScope: jsonb('in_scope').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  outOfScope: jsonb('out_of_scope').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  status: text('status').$type<IntentStatus>().notNull().default('ready'),
  confidence: text('confidence').$type<IntentConfidence>(),
  reason: text('reason'),
  sources: jsonb('sources').$type<IntentSource[]>().notNull().default(sql`'[]'::jsonb`),
  sourceVersions: jsonb('source_versions').$type<Record<string, string>>(),
  riskAreas: jsonb('risk_areas').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  headSha: text('head_sha'),
  baseSha: text('base_sha'),
  metadataFingerprint: text('metadata_fingerprint'),
  baseFingerprint: text('base_fingerprint'),
  inputFingerprint: text('input_fingerprint'),
  selectedSources: jsonb('selected_sources').$type<string[]>(),
  discoveredLinks: text('discovered_links'),
  provider: text('provider'),
  model: text('model'),
  promptVersion: text('prompt_version'),
  generatedAt: timestamp('generated_at', { withTimezone: true }),
  attempt: integer('attempt').notNull().default(0),
}, (t) => [
  check('pr_intent_status_check', sql`${t.status} in ('ready', 'incomplete', 'unavailable')`),
  check('pr_intent_confidence_check', sql`${t.confidence} in ('high', 'medium', 'low')`),
]);

// A launch can create several agent runs. Charge its shared classification here
// so cancelling or deleting individual agent runs cannot duplicate the price.
export const prIntentUsage = pgTable('pr_intent_usage', {
  prId: uuid('pr_id').notNull().references(() => pullRequests.id, { onDelete: 'cascade' }),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  attempt: integer('attempt').notNull(),
  costUsd: doublePrecision('cost_usd'),
  costSource: text('cost_source', { enum: ['reported', 'estimated'] }),
  modelCall: jsonb('model_call').$type<import('../../modules/reviews/domain/intent.js').ModelCall>(),
}, (t) => [
  primaryKey({ columns: [t.prId, t.attempt] }),
  index('pr_intent_usage_workspace_pr_idx').on(t.workspaceId, t.prId),
  check('pr_intent_usage_cost_source_check', sql`${t.costSource} in ('reported', 'estimated')`),
]);

export const prBrief = pgTable('pr_brief', {
  prId: uuid('pr_id')
    .primaryKey()
    .references(() => pullRequests.id, { onDelete: 'cascade' }),
  json: jsonb('json').notNull(),
});
