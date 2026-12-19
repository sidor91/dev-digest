import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  doublePrecision,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { agents } from './agents';
import { workspaces } from './core';
import { repos } from './repos';
import { agentRuns } from './runs';

// ============================================================ Export to CI
// Spec docs/specs/2026-12-17-export-to-ci. Written only by the CI module's store.
// Drizzle `enum` options narrow TypeScript only, so every closed set also has a CHECK.

/**
 * One installation per repository (AC-33). `repo` holds the full name. The
 * `pending` or `active` state is not stored: it is derived from the `ci_runs`
 * rows that link to the installation (AC-52).
 */
export const ciInstallations = pgTable(
  'ci_installations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    agentId: uuid('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    repoId: uuid('repo_id')
      .notNull()
      .references(() => repos.id, { onDelete: 'cascade' }),
    repo: text('repo').notNull(),
    targetType: text('target_type', { enum: ['gha', 'circle', 'jenkins', 'cli'] }).notNull(),
    /** The agent's `version` when the files were generated (AC-53). */
    configVersion: integer('config_version').notNull(),
    ciFailOn: text('ci_fail_on', { enum: ['never', 'critical', 'warning', 'any'] }).notNull(),
    postAs: text('post_as', { enum: ['github_review', 'pr_comment', 'none'] }).notNull(),
    triggers: text('triggers').array().notNull(),
    prUrl: text('pr_url'),
    /** sha256 over the generated manifest and skill files, to tell when they are outdated (AC-54). */
    filesDigest: text('files_digest').notNull(),
    installedAt: timestamp('installed_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('ci_installations_repo_uq').on(t.repoId),
    index('ci_installations_agent_idx').on(t.agentId),
    check('ci_installations_ci_fail_on_check', sql`${t.ciFailOn} in ('never', 'critical', 'warning', 'any')`),
    check('ci_installations_post_as_check', sql`${t.postAs} in ('github_review', 'pr_comment', 'none')`),
    check(
      'ci_installations_triggers_check',
      sql`cardinality(${t.triggers}) >= 1 and ${t.triggers} <@ array['opened', 'synchronize', 'reopened']`,
    ),
  ],
);

/**
 * One row per GitHub workflow run (AC-36); every row comes from CI. `status`
 * holds the verdict. The repository and agent names are copied so a run keeps
 * them after the installation, the agent or the repository is removed.
 */
export const ciRuns = pgTable(
  'ci_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    ciInstallationId: uuid('ci_installation_id').references(() => ciInstallations.id, {
      onDelete: 'set null',
    }),
    repoId: uuid('repo_id').references(() => repos.id, { onDelete: 'set null' }),
    repoFullName: text('repo_full_name').notNull(),
    agentId: uuid('agent_id').references(() => agents.id, { onDelete: 'set null' }),
    agentName: text('agent_name').notNull(),
    githubRunId: bigint('github_run_id', { mode: 'number' }).notNull(),
    runAttempt: integer('run_attempt').notNull(),
    commitSha: text('commit_sha').notNull(),
    prNumber: integer('pr_number'),
    prUrl: text('pr_url'),
    ranAt: timestamp('ran_at', { withTimezone: true }).notNull(),
    status: text('status', { enum: ['running', 'passed', 'blocked', 'error'] }).notNull(),
    errorReason: text('error_reason'),
    critical: integer('critical'),
    warning: integer('warning'),
    suggestion: integer('suggestion'),
    findingsCount: integer('findings_count'),
    costUsd: doublePrecision('cost_usd'),
    durationS: doublePrecision('duration_s'),
    githubUrl: text('github_url').notNull(),
    /** Unused since 0023: every row is from CI. Kept from the first schema. */
    source: text('source'),
    /** The `agent_runs` row written for an accepted artifact (AC-43). */
    agentRunId: uuid('agent_run_id').references(() => agentRuns.id, { onDelete: 'set null' }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('ci_runs_ws_github_run_uq').on(t.workspaceId, t.githubRunId),
    index('ci_runs_ws_ran_at_idx').on(t.workspaceId, t.ranAt.desc()),
    index('ci_runs_installation_idx').on(t.ciInstallationId),
    check('ci_runs_status_check', sql`${t.status} in ('running', 'passed', 'blocked', 'error')`),
  ],
);
