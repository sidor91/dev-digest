import { and, eq, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.js';
import { prCommits, prFiles, pullImportOrder, pullRequests } from '../../../db/schema.js';
import type { PullImport } from '../application/import-pull.js';

function date(value: string | null | undefined) {
  return value ? new Date(value) : null;
}

export function createPullImport(db: Db): PullImport {
  return {
    async begin() {
      const [row] = await db.execute<{ import_order: string }>(
        sql`select nextval(${pullImportOrder.seqName})::text as import_order`,
      );
      return BigInt(row!.import_order);
    },

    async metadata(workspaceId, repoId, pull, order) {
      const fields = {
        title: pull.title, author: pull.author, branch: pull.branch, base: pull.base,
        headSha: pull.head_sha, baseSha: pull.base_sha ?? null, body: pull.body ?? null,
        status: pull.status, updatedAt: date(pull.updated_at), importOrder: order,
      };
      await db.insert(pullRequests).values({
        workspaceId, repoId, number: pull.number, ...fields,
        additions: pull.additions, deletions: pull.deletions, filesCount: pull.files_count,
        openedAt: date(pull.opened_at),
      }).onConflictDoUpdate({
        target: [pullRequests.repoId, pullRequests.number],
        set: {
          ...fields,
          updatedAt: sql`coalesce(excluded.updated_at, ${pullRequests.updatedAt})`,
          // Legacy rows had no patch revision marker. Preserve the old marker
          // when syncing fresher metadata until the matching detail is imported.
          detailHeadSha: sql`coalesce(${pullRequests.detailHeadSha}, case when
            exists (select 1 from ${prFiles} where ${prFiles.prId} = ${pullRequests.id}) or
            exists (select 1 from ${prCommits} where ${prCommits.prId} = ${pullRequests.id})
            then ${pullRequests.headSha} end)`,
          detailBaseSha: sql`case when ${pullRequests.detailHeadSha} is null then ${pullRequests.baseSha} else ${pullRequests.detailBaseSha} end`,
        },
        setWhere: sql`${pullRequests.importOrder} < excluded.import_order and
          (excluded.updated_at is null or ${pullRequests.updatedAt} is null or excluded.updated_at >= ${pullRequests.updatedAt})`,
      });
    },

    async detail(workspaceId, prId, pull, order) {
      return db.transaction(async (tx) => {
        const scope = and(eq(pullRequests.id, prId), eq(pullRequests.workspaceId, workspaceId));
        const [current] = await tx.select().from(pullRequests).where(scope).for('update');
        if (!current) return false;
        const updatedAt = date(pull.updated_at);
        const baseSha = pull.base_sha ?? null;
        const superseded = current.importOrder >= order || Boolean(updatedAt && current.updatedAt && updatedAt < current.updatedAt);
        const matchesCurrent = baseSha !== null && current.headSha === pull.head_sha && current.baseSha === baseSha;
        const hasCurrentDetail = current.detailHeadSha === pull.head_sha && current.detailBaseSha === baseSha;
        // A later list sync may supersede metadata while this detail request
        // still provides the missing files and commits for its exact revision.
        if (superseded && (!matchesCurrent || hasCurrentDetail)) return false;
        const metadata = {
          title: pull.title, author: pull.author, branch: pull.branch, base: pull.base,
          headSha: pull.head_sha, baseSha, body: pull.body ?? null,
          status: pull.status, updatedAt: updatedAt ?? current.updatedAt, importOrder: order,
          linkedIssueNumber: pull.linked_issue === undefined ? current.linkedIssueNumber : pull.linked_issue?.number ?? null,
        };
        await tx.update(pullRequests).set({
          ...(superseded ? {} : metadata),
          detailHeadSha: pull.head_sha, detailBaseSha: baseSha,
          additions: pull.additions, deletions: pull.deletions, filesCount: pull.files_count,
        }).where(scope);
        await tx.delete(prFiles).where(eq(prFiles.prId, prId));
        if (pull.files.length) {
          await tx.insert(prFiles).values(pull.files.map((file) => ({
            prId, path: file.path, additions: file.additions, deletions: file.deletions, patch: file.patch ?? null,
          })));
        }
        await tx.delete(prCommits).where(eq(prCommits.prId, prId));
        if (pull.commits.length) {
          await tx.insert(prCommits).values(pull.commits.map((commit) => ({
            prId, sha: commit.sha, message: commit.message, author: commit.author, committedAt: date(commit.committed_at),
          })));
        }
        return !superseded;
      });
    },

    async readLocalDetail(workspaceId, prId) {
      return db.transaction(async (tx) => {
        const [pull] = await tx.select().from(pullRequests)
          .where(and(eq(pullRequests.id, prId), eq(pullRequests.workspaceId, workspaceId)));
        if (!pull) return undefined;
        const matchingDiff = !pull.detailHeadSha || (pull.detailHeadSha === pull.headSha && pull.detailBaseSha === pull.baseSha);
        const files = matchingDiff ? await tx.select().from(prFiles).where(eq(prFiles.prId, prId)) : [];
        const commits = matchingDiff ? await tx.select().from(prCommits).where(eq(prCommits.prId, prId)) : [];
        return {
          number: pull.number,
          title: pull.title,
          author: pull.author,
          branch: pull.branch,
          base: pull.base,
          base_sha: pull.baseSha,
          head_sha: pull.headSha,
          additions: pull.additions,
          deletions: pull.deletions,
          files_count: pull.filesCount,
          status: pull.status,
          opened_at: pull.openedAt?.toISOString() ?? null,
          updated_at: pull.updatedAt?.toISOString() ?? null,
          body: pull.body,
          files: files.map(({ path, additions, deletions, patch }) => ({ path, additions, deletions, patch })),
          commits: commits.map(({ sha, message, author, committedAt }) => ({
            sha, message, author, committed_at: committedAt?.toISOString() ?? null,
          })),
        };
      }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
    },
  };
}
