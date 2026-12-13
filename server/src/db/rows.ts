import * as t from './schema.js';
import type { ContextAttachmentRow } from './schema/_shared.js';

/**
 * Shared row types inferred from the Drizzle schema.
 *
 * They live here — next to the schema — rather than inside a module's
 * `repository.ts`, so cross-cutting consumers (ci, eval, performance,
 * conformance, compose, hooks, runs, reviews) can reference a row shape
 * WITHOUT importing another module's data layer. Each owning repository
 * re-exports its row from here to keep its public type API unchanged.
 */
export type AgentRow = typeof t.agents.$inferSelect;
export type AgentVersionRow = typeof t.agentVersions.$inferSelect;
export type FindingRow = typeof t.findings.$inferSelect;
export type PullRow = typeof t.pullRequests.$inferSelect;
export type AgentRunRow = typeof t.agentRuns.$inferSelect;
export type EvalCaseRow = typeof t.evalCases.$inferSelect;
export type EvalRunRow = typeof t.evalRuns.$inferSelect;
export type EvalRunResultRow = typeof t.evalRunResults.$inferSelect;
export type EvalDatasetVersionRow = typeof t.evalDatasetVersions.$inferSelect;

/**
 * Entries of a stored `context_attachments` value (`agents` or `skills`). The
 * column CHECK only guarantees a JSON array, so entries without a string repo
 * ID and path are dropped rather than trusted. Every reader of the column uses
 * this, so a malformed row never reaches a caller.
 */
export function parseContextAttachments(value: unknown): ContextAttachmentRow[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((row: Partial<ContextAttachmentRow> | null) =>
    row && typeof row.repo_id === 'string' && typeof row.path === 'string'
      ? [{ repo_id: row.repo_id, path: row.path }]
      : [],
  );
}
