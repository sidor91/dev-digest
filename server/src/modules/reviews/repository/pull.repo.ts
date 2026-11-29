import { and, asc, desc, eq } from 'drizzle-orm';
import type { Db } from '../../../db/client.js';
import * as t from '../../../db/schema.js';
import type { PullRow } from '../../../db/rows.js';

// ---- PR lookup (workspace-scoped) -----------------------------------------

export async function getPull(
  db: Db,
  workspaceId: string,
  prId: string,
): Promise<PullRow | undefined> {
  const [row] = await db
    .select()
    .from(t.pullRequests)
    .where(and(eq(t.pullRequests.workspaceId, workspaceId), eq(t.pullRequests.id, prId)));
  return row;
}

export async function getRepo(
  db: Db,
  repoId: string,
): Promise<typeof t.repos.$inferSelect | undefined> {
  const [row] = await db.select().from(t.repos).where(eq(t.repos.id, repoId));
  return row;
}

export async function loadPullRevision(db: Db, workspaceId: string, prId: string) {
  return db.transaction(async (tx) => {
    const [pull] = await tx.select().from(t.pullRequests)
      .where(and(eq(t.pullRequests.workspaceId, workspaceId), eq(t.pullRequests.id, prId)));
    if (!pull) return undefined;
    const matchingDiff = !pull.detailHeadSha || (pull.detailHeadSha === pull.headSha && pull.detailBaseSha === pull.baseSha);
    const files = matchingDiff
      ? await tx.select().from(t.prFiles).where(eq(t.prFiles.prId, prId)).orderBy(asc(t.prFiles.path))
      : [];
    const commits = matchingDiff
      ? await tx.select({ message: t.prCommits.message }).from(t.prCommits)
        .where(eq(t.prCommits.prId, prId)).orderBy(desc(t.prCommits.committedAt), asc(t.prCommits.sha)).limit(12)
      : [];
    return { pull, files, commits: commits.map(({ message }) => message.slice(0, 300)), matchingDiff };
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
}

/**
 * Record the commit a review just ran against, so the PR list can derive
 * `reviewed` vs `needs_review` (head moved since the last review) vs `stale`.
 */
export async function markReviewed(db: Pick<Db, 'update'>, prId: string, sha: string): Promise<void> {
  await db
    .update(t.pullRequests)
    .set({ lastReviewedSha: sha })
    .where(and(eq(t.pullRequests.id, prId), eq(t.pullRequests.headSha, sha)));
}
