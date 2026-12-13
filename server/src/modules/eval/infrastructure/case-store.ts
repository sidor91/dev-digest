import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { EvalExpectation } from '@devdigest/shared';
import type { Db } from '../../../db/client.js';
import type { EvalCaseRow } from '../../../db/rows.js';
import { evalCases } from '../../../db/schema.js';
import type {
  CaseSource,
  CaseWriteResult,
  EvalCaseContent,
  EvalCaseStore,
  StoredEvalCase,
} from '../application/ports.js';

const UNIQUE_VIOLATION = '23505';
const FOREIGN_KEY_VIOLATION = '23503';
const NAME_INDEX = 'eval_cases_agent_name_lower_uq';
/** The foreign keys of a case's source finding and pull request (AC-5). */
const SOURCE_KEYS = new Set([
  'eval_cases_source_finding_id_findings_id_fk',
  'eval_cases_source_pr_id_pull_requests_id_fk',
]);

/** `source_gone`: the source finding or pull request was deleted after it was resolved. */
type WriteResult = CaseWriteResult | { kind: 'source_gone' };

const StoredExpectations = z.array(EvalExpectation);

/** The PostgreSQL error Drizzle wraps in `cause` (server INSIGHTS 2026-12-04). */
function pgError(error: unknown): { code?: unknown; constraint_name?: unknown } | undefined {
  return (error as { cause?: { code?: unknown; constraint_name?: unknown } }).cause;
}

/** The case's expectations column, parsed with the shared contract (the CHECK guarantees only an array). */
function parseExpectations(row: EvalCaseRow): StoredEvalCase['expectations'] {
  const parsed = StoredExpectations.safeParse(row.expectations);
  // A plain error, not the ZodError: the API maps a ZodError to 422, and this is a storage fault.
  if (!parsed.success) throw new Error(`stored eval case ${row.id} has expectations that do not parse`);
  return parsed.data;
}

function toStored(row: EvalCaseRow): StoredEvalCase {
  return {
    id: row.id,
    agent_id: row.agentId,
    name: row.name,
    input_diff: row.inputDiff,
    pr_title: row.prTitle,
    pr_description: row.prDescription,
    expectations: parseExpectations(row),
    expect_no_findings: row.expectNoFindings,
    notes: row.notes,
    source_finding_id: row.sourceFindingId,
    source_pr_id: row.sourcePrId,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}

function columns(content: EvalCaseContent) {
  return {
    name: content.name,
    inputDiff: content.input_diff,
    prTitle: content.pr_title,
    prDescription: content.pr_description,
    expectations: content.expectations,
    expectNoFindings: content.expect_no_findings,
    notes: content.notes,
  };
}

/**
 * Maps a duplicate name to `name_taken` (AC-15), a vanished source finding or
 * pull request to `source_gone`, and a vanished agent to `not_found`. Any
 * other failure is rethrown as a new error with only the SQLSTATE and
 * constraint: Drizzle's error message lists the query
 * parameters, which hold the case diff, and the API's error handler would
 * send that message back and log it (spec, Edge cases: run logs do not print
 * case diffs, which may hold real secrets).
 */
async function write(run: () => Promise<EvalCaseRow | undefined>): Promise<WriteResult> {
  let row: EvalCaseRow | undefined;
  try {
    row = await run();
  } catch (error) {
    const cause = pgError(error);
    if (cause?.code === UNIQUE_VIOLATION && cause.constraint_name === NAME_INDEX) return { kind: 'name_taken' };
    if (cause?.code === FOREIGN_KEY_VIOLATION) {
      return SOURCE_KEYS.has(String(cause.constraint_name)) ? { kind: 'source_gone' } : { kind: 'not_found' };
    }
    const code = typeof cause?.code === 'string' ? cause.code : 'unknown';
    const constraint = typeof cause?.constraint_name === 'string' ? `, constraint ${cause.constraint_name}` : '';
    throw new Error(`Saving the eval case failed (SQLSTATE ${code}${constraint})`);
  }
  return row ? { kind: 'saved', case: toStored(row) } : { kind: 'not_found' };
}

export class DrizzleEvalCaseStore implements EvalCaseStore {
  constructor(private readonly db: Db) {}

  async list(workspaceId: string, agentId: string): Promise<StoredEvalCase[]> {
    const rows = await this.db
      .select()
      .from(evalCases)
      .where(and(eq(evalCases.workspaceId, workspaceId), eq(evalCases.agentId, agentId)))
      .orderBy(asc(evalCases.createdAt), asc(evalCases.id));
    return rows.map(toStored);
  }

  async find(workspaceId: string, caseId: string): Promise<StoredEvalCase | undefined> {
    const [row] = await this.db
      .select()
      .from(evalCases)
      .where(and(eq(evalCases.workspaceId, workspaceId), eq(evalCases.id, caseId)));
    return row && toStored(row);
  }

  async listFromFinding(workspaceId: string, findingId: string): Promise<{ id: string; name: string }[]> {
    return this.db
      .select({ id: evalCases.id, name: evalCases.name })
      .from(evalCases)
      .where(and(eq(evalCases.workspaceId, workspaceId), eq(evalCases.sourceFindingId, findingId)))
      .orderBy(asc(evalCases.createdAt), asc(evalCases.id));
  }

  /** A source deleted since it was resolved is dropped, and the case is saved without it (AC-5). */
  async insert(
    workspaceId: string,
    agentId: string,
    content: EvalCaseContent,
    source: CaseSource | null,
  ): Promise<CaseWriteResult> {
    const result = await write(async () => {
      const [row] = await this.db
        .insert(evalCases)
        .values({
          workspaceId,
          agentId,
          ...columns(content),
          sourceFindingId: source?.finding_id ?? null,
          sourcePrId: source?.pr_id ?? null,
        })
        .returning();
      return row;
    });
    // Without a source no source key can fail, so this retries at most once.
    return result.kind === 'source_gone' ? this.insert(workspaceId, agentId, content, null) : result;
  }

  async update(workspaceId: string, caseId: string, content: EvalCaseContent): Promise<CaseWriteResult> {
    const result = await write(async () => {
      const [row] = await this.db
        .update(evalCases)
        .set({ ...columns(content), updatedAt: sql`now()` })
        .where(and(eq(evalCases.workspaceId, workspaceId), eq(evalCases.id, caseId)))
        .returning();
      return row;
    });
    // An update leaves the source columns alone, so their keys are not checked again.
    return result.kind === 'source_gone' ? { kind: 'not_found' } : result;
  }

  async remove(workspaceId: string, caseId: string): Promise<boolean> {
    const rows = await this.db
      .delete(evalCases)
      .where(and(eq(evalCases.workspaceId, workspaceId), eq(evalCases.id, caseId)))
      .returning({ id: evalCases.id });
    return rows.length > 0;
  }
}
