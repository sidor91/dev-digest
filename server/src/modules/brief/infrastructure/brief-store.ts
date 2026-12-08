import { and, eq, sql } from 'drizzle-orm';
import { PrBrief } from '@devdigest/shared';
import type { Db } from '../../../db/client.js';
import { prBrief, pullRequests, repos } from '../../../db/schema.js';
import type { BriefPull, BriefStore, StoredBrief } from '../application/ports.js';

// The port's brief and the wire contract must stay the same shape, so a stored
// brief is served unchanged and a generated one always parses on read.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const _storedBriefMatchesContract: Same<StoredBrief, PrBrief> = true;

/** PostgreSQL: a foreign key no longer matches (the pull request was deleted mid-statement). */
const FOREIGN_KEY_VIOLATION = '23503';

export interface BriefStoreOptions {
  /** Called when a stored row does not parse as a `PrBrief`; the row then reads as null. */
  onInvalidRow?: (prId: string, error: unknown) => void;
}

/**
 * The `pr_brief` table: one brief per pull request, the whole `PrBrief` in
 * `json` (plan D2). The table and its foreign key to `pull_requests` with
 * `on delete cascade` come from `0000_init.sql`; no migration is needed.
 */
export class DrizzleBriefStore implements BriefStore {
  constructor(
    private readonly db: Db,
    private readonly options: BriefStoreOptions = {},
  ) {}

  async findPull(workspaceId: string, prId: string): Promise<BriefPull | undefined> {
    const [row] = await this.db
      .select({
        id: pullRequests.id,
        repoId: pullRequests.repoId,
        owner: repos.owner,
        name: repos.name,
        number: pullRequests.number,
        headSha: pullRequests.headSha,
      })
      .from(pullRequests)
      .innerJoin(repos, eq(repos.id, pullRequests.repoId))
      .where(and(eq(pullRequests.id, prId), eq(pullRequests.workspaceId, workspaceId)))
      .limit(1);
    return row;
  }

  async read(prId: string): Promise<StoredBrief | null> {
    const [row] = await this.db.select({ json: prBrief.json }).from(prBrief).where(eq(prBrief.prId, prId)).limit(1);
    if (!row) return null;
    // A row written by an older contract version reads as no brief (spec, Edge cases).
    const parsed = PrBrief.safeParse(row.json);
    if (!parsed.success) {
      this.options.onInvalidRow?.(prId, parsed.error);
      return null;
    }
    return parsed.data;
  }

  /**
   * One `INSERT … SELECT … FROM pull_requests … ON CONFLICT DO UPDATE`: the
   * row is written only while the pull request exists. A pull request deleted
   * before the statement selects no row; one deleted while it runs fails the
   * foreign key check. Both return false and leave nothing behind.
   */
  async replace(prId: string, brief: StoredBrief): Promise<boolean> {
    try {
      const rows = await this.db.execute<{ pr_id: string }>(sql`
        insert into ${prBrief} (pr_id, json)
        select ${pullRequests.id}, ${JSON.stringify(brief)}::jsonb
        from ${pullRequests}
        where ${pullRequests.id} = ${prId}
        on conflict (pr_id) do update set json = excluded.json
        returning pr_id
      `);
      return rows.length === 1;
    } catch (error) {
      // Drizzle wraps the PostgreSQL error (server INSIGHTS 2026-12-04).
      const cause = (error as { cause?: { code?: unknown } }).cause;
      if (cause?.code === FOREIGN_KEY_VIOLATION) return false;
      throw error;
    }
  }
}
