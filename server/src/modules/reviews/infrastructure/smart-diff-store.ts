import { and, asc, desc, eq } from 'drizzle-orm';
import type { Db } from '../../../db/client.js';
import * as t from '../../../db/schema.js';

export function smartDiffStore(db: Db) {
  return (workspaceId: string, prId: string) => db.transaction(async tx => {
    const [pull] = await tx.select().from(t.pullRequests).where(and(eq(t.pullRequests.id, prId), eq(t.pullRequests.workspaceId, workspaceId)));
    if (!pull) return undefined;
    const matching = !pull.detailHeadSha || (pull.detailHeadSha === pull.headSha && pull.detailBaseSha === pull.baseSha);
    const files = matching ? await tx.select({ path: t.prFiles.path, additions: t.prFiles.additions, deletions: t.prFiles.deletions }).from(t.prFiles).where(eq(t.prFiles.prId, prId)).orderBy(asc(t.prFiles.path)) : [];
    const [latest] = await tx.select({ id: t.reviews.id }).from(t.reviews).where(and(eq(t.reviews.prId, prId), eq(t.reviews.workspaceId, workspaceId), eq(t.reviews.kind, 'review'))).orderBy(desc(t.reviews.createdAt), desc(t.reviews.id)).limit(1);
    const findings = latest && matching ? await tx.select({ file: t.findings.file, startLine: t.findings.startLine }).from(t.findings).where(eq(t.findings.reviewId, latest.id)) : [];
    return { files, findings };
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
}
