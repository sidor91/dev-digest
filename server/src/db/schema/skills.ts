import { sql } from 'drizzle-orm';
import { pgTable, uuid, text, integer, boolean, jsonb, primaryKey, check } from 'drizzle-orm/pg-core';
import { now, type ContextAttachmentRow } from './_shared';
import { workspaces } from './core';

export const skills = pgTable('skills', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id')
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  description: text('description').notNull(),
  type: text('type', { enum: ['rubric', 'convention', 'security', 'custom'] }).notNull(),
  source: text('source', {
    enum: ['manual', 'imported_file', 'imported_url', 'extracted', 'community'],
  }).notNull(),
  body: text('body').notNull(),
  enabled: boolean('enabled').notNull().default(true),
  version: integer('version').notNull().default(1),
  evidenceFiles: jsonb('evidence_files').$type<string[]>(),
  // Project context documents attached by hand, in order: `[{ repo_id, path }]`.
  // Written only by the attachment endpoints, so a change bumps no version.
  contextAttachments: jsonb('context_attachments')
    .$type<ContextAttachmentRow[]>()
    .notNull()
    .default(sql`'[]'::jsonb`),
  createdAt: now(),
}, (t) => [
  check('skills_context_attachments_array_check', sql`jsonb_typeof(${t.contextAttachments}) = 'array'`),
]);

export const skillVersions = pgTable(
  'skill_versions',
  {
    skillId: uuid('skill_id')
      .notNull()
      .references(() => skills.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    body: text('body').notNull(),
    createdAt: now(),
  },
  (t) => ({ pk: primaryKey({ columns: [t.skillId, t.version] }) }),
);
