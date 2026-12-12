import { and, eq, sql } from 'drizzle-orm';
import { OnboardingTour } from '@devdigest/shared';
import type { Db } from '../../../db/client.js';
import { onboarding, repos } from '../../../db/schema.js';
import type { StoredTour, TourRepo, TourStore } from '../application/ports.js';

// The port's tour and the wire contract must stay the same shape.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const _storedTourMatchesContract: Same<StoredTour, OnboardingTour> = true;

/** PostgreSQL: a foreign key no longer matches (the repository was deleted mid-statement). */
const FOREIGN_KEY_VIOLATION = '23503';

export interface TourStoreOptions {
  /** Called when a stored row does not parse as an `OnboardingTour`; the row then reads as null. */
  onInvalidRow?: (repoId: string, error: unknown) => void;
}

/**
 * The `onboarding` table: one tour per repository. The header columns hold
 * the commit, counts, model, tokens, and cost; `json` holds the five sections
 * `{ architecture, critical_paths, run_steps, reading_path, first_tasks }`.
 */
export class DrizzleTourStore implements TourStore {
  constructor(
    private readonly db: Db,
    private readonly options: TourStoreOptions = {},
  ) {}

  async findRepo(workspaceId: string, repoId: string): Promise<TourRepo | undefined> {
    const [row] = await this.db
      .select({ owner: repos.owner, name: repos.name, fullName: repos.fullName, clonePath: repos.clonePath })
      .from(repos)
      .where(and(eq(repos.id, repoId), eq(repos.workspaceId, workspaceId)))
      .limit(1);
    return row;
  }

  async read(repoId: string): Promise<StoredTour | null> {
    const [row] = await this.db.select().from(onboarding).where(eq(onboarding.repoId, repoId)).limit(1);
    if (!row) return null;
    const sections = typeof row.json === 'object' && row.json !== null ? row.json : {};
    const parsed = OnboardingTour.safeParse({
      ...sections,
      // Header columns win over any same-named key in `json`.
      commit_sha: row.commitSha,
      files_indexed: row.filesIndexed,
      generated_at: row.generatedAt.toISOString(),
      model: row.model,
      tokens_in: row.tokensIn,
      tokens_out: row.tokensOut,
      cost_usd: row.costUsd,
    });
    if (!parsed.success) {
      this.options.onInvalidRow?.(repoId, parsed.error);
      return null;
    }
    return parsed.data;
  }

  /**
   * One `INSERT … SELECT … FROM repos … ON CONFLICT DO UPDATE`: the row is
   * written only while the repository exists. A repository deleted before the
   * statement selects no row; one deleted while it runs fails the foreign key
   * check. Both return false and leave nothing behind.
   */
  async replace(repoId: string, tour: StoredTour): Promise<boolean> {
    const sections = {
      architecture: tour.architecture,
      critical_paths: tour.critical_paths,
      run_steps: tour.run_steps,
      reading_path: tour.reading_path,
      first_tasks: tour.first_tasks,
    };
    try {
      const rows = await this.db.execute<{ repo_id: string }>(sql`
        insert into ${onboarding} (
          repo_id, commit_sha, files_indexed, generated_at, model, tokens_in, tokens_out, cost_usd, json
        )
        select ${repos.id}, ${tour.commit_sha}, ${tour.files_indexed}, ${tour.generated_at}::timestamptz,
          ${tour.model}, ${tour.tokens_in}, ${tour.tokens_out}, ${tour.cost_usd}::double precision,
          ${JSON.stringify(sections)}::jsonb
        from ${repos}
        where ${repos.id} = ${repoId}
        on conflict (repo_id) do update set
          commit_sha = excluded.commit_sha,
          files_indexed = excluded.files_indexed,
          generated_at = excluded.generated_at,
          model = excluded.model,
          tokens_in = excluded.tokens_in,
          tokens_out = excluded.tokens_out,
          cost_usd = excluded.cost_usd,
          json = excluded.json
        returning repo_id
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
