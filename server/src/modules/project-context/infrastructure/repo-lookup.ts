import { and, eq } from 'drizzle-orm';
import type { RepoRef } from '@devdigest/shared/adapters';
import type { Db } from '../../../db/client.js';
import { repos } from '../../../db/schema.js';

/** The workspace's repository by ID, as a Git reference; undefined when absent. */
export async function findRepo(db: Db, workspaceId: string, repoId: string): Promise<RepoRef | undefined> {
  const [row] = await db
    .select({ owner: repos.owner, name: repos.name })
    .from(repos)
    .where(and(eq(repos.id, repoId), eq(repos.workspaceId, workspaceId)));
  return row;
}
