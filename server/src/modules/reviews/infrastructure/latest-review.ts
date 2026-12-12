import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.js';
import * as t from '../../../db/schema.js';

/** One finding of the latest review, as the PR Brief lists it. */
export interface LatestReviewFinding {
  file: string;
  /** The finding's start line. */
  line: number;
  severity: string;
  title: string;
}

/**
 * Findings of the pull request's latest review: the newest `reviews` row of
 * kind `review` in the workspace, the same selection as the Smart Diff and the
 * Files changed tab. Dismissed findings are left out, as the brief banner
 * leaves them out of its blocker count. Null when the pull request has no such
 * review; an empty list when that review has no findings left. Ordered most severe first, then by
 * file and start line, so a list cut to its first items keeps the most severe.
 */
export async function latestReviewFindings(
  db: Db,
  workspaceId: string,
  prId: string,
): Promise<LatestReviewFinding[] | null> {
  return db.transaction(
    async (tx) => {
      const [latest] = await tx
        .select({ id: t.reviews.id })
        .from(t.reviews)
        .where(and(eq(t.reviews.prId, prId), eq(t.reviews.workspaceId, workspaceId), eq(t.reviews.kind, 'review')))
        .orderBy(desc(t.reviews.createdAt), desc(t.reviews.id))
        .limit(1);
      if (!latest) return null;
      return tx
        .select({ file: t.findings.file, line: t.findings.startLine, severity: t.findings.severity, title: t.findings.title })
        .from(t.findings)
        .where(and(eq(t.findings.reviewId, latest.id), isNull(t.findings.dismissedAt)))
        .orderBy(
          sql`case ${t.findings.severity} when 'CRITICAL' then 0 when 'WARNING' then 1 when 'SUGGESTION' then 2 else 3 end`,
          asc(t.findings.file),
          asc(t.findings.startLine),
          asc(t.findings.id),
        );
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}
