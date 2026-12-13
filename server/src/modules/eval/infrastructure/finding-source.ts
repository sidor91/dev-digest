import { and, eq } from 'drizzle-orm';
import type { GitClient } from '@devdigest/shared/adapters';
import type { Db } from '../../../db/client.js';
import { findings, reviews } from '../../../db/schema.js';
import { loadDiff } from '../../reviews/diff-loader.js';
import { getRepo, loadPullRevision } from '../../reviews/repository/pull.repo.js';
import type { EvalFindingSource, SourceFinding, SourcePull } from '../application/ports.js';

/** Finding ids are UUIDs; another string would make Postgres fail the query (22P02) instead of finding nothing. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Reads findings, their decisions and review agents, and pull requests with
 * their current diff, through the reviews module's data (spec, Module
 * interactions). The diff is loaded as a review run loads it: `git diff` of
 * the clone, else the stored `pr_files` patches (`loadDiff`).
 */
export class DrizzleFindingSource implements EvalFindingSource {
  constructor(
    private readonly db: Db,
    /** Resolved on use, not at startup, like the other modules' adapters. */
    private readonly git: () => Pick<GitClient, 'diff' | 'resolveCommit'>,
  ) {}

  async find(workspaceId: string, findingId: string): Promise<SourceFinding | undefined> {
    if (!UUID.test(findingId)) return undefined;
    const [row] = await this.db
      .select({ finding: findings, prId: reviews.prId, agentId: reviews.agentId })
      .from(findings)
      .innerJoin(reviews, eq(reviews.id, findings.reviewId))
      .where(and(eq(findings.id, findingId), eq(reviews.workspaceId, workspaceId)));
    if (!row) return undefined;
    const { finding } = row;
    return {
      id: finding.id,
      pr_id: row.prId,
      agent_id: row.agentId,
      file: finding.file,
      start_line: finding.startLine,
      end_line: finding.endLine,
      severity: finding.severity,
      category: finding.category,
      title: finding.title,
      accepted_at: finding.acceptedAt,
      dismissed_at: finding.dismissedAt,
    };
  }

  async pull(workspaceId: string, prId: string): Promise<SourcePull | undefined> {
    const revision = await loadPullRevision(this.db, workspaceId, prId);
    if (!revision) return undefined;
    const { pull, files } = revision;
    return {
      title: pull.title,
      description: pull.body ?? '',
      // `files` is empty when the stored detail belongs to another revision of the pull request.
      diff: { raw: await this.rawDiff(revision), changedFiles: files.map(({ path }) => path) },
    };
  }

  /** The current raw diff, or null when none can be loaded: no repository row, or `loadDiff` throws (AC-8). */
  private async rawDiff({ pull, files, matchingDiff }: NonNullable<Awaited<ReturnType<typeof loadPullRevision>>>) {
    const repo = await getRepo(this.db, pull.repoId);
    if (!repo) return null;
    try {
      return (await loadDiff(this.git(), pull, repo, files, matchingDiff)).diff.raw;
    } catch {
      // Not cloned and no stored patches, or a stale stored revision: the editor asks for a pasted diff.
      return null;
    }
  }
}
