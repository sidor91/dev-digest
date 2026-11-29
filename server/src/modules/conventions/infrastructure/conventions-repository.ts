import { createHash } from 'node:crypto';
import { and, asc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.js';
import { conventionScanOrder, conventions, repos } from '../../../db/schema.js';
import { createSkillWithVersion } from '../../skills/infrastructure/skills-repository.js';
import type { CandidatePatch, CandidateStore, GroundedCandidate, RepoScope } from '../application/conventions.js';
import type { ConventionSkillDraft } from '../application/skill.js';

function scopeCondition({ repoId, workspaceId }: RepoScope) {
  return and(eq(conventions.repoId, repoId), eq(conventions.workspaceId, workspaceId));
}

export class ConventionsRepository implements CandidateStore {
  constructor(private readonly db: Db) {}

  async nextScanOrder(): Promise<bigint> {
    const [row] = await this.db.execute<{ scan_order: string }>(
      sql`select nextval(${conventionScanOrder.seqName})::text as scan_order`,
    );
    return BigInt(row!.scan_order);
  }

  async checkout({ repoId, workspaceId }: RepoScope) {
    const [row] = await this.db.select({
      owner: repos.owner,
      name: repos.name,
      clonePath: repos.clonePath,
    }).from(repos).where(and(eq(repos.id, repoId), eq(repos.workspaceId, workspaceId)));
    return row;
  }

  list(scope: RepoScope) {
    return this.db.select().from(conventions).where(scopeCondition(scope))
      .orderBy(asc(conventions.rule), asc(conventions.id));
  }

  async saveScan(scope: RepoScope, scanOrder: bigint, candidates: GroundedCandidate[]) {
    if (candidates.length) {
      const values = candidates.map((candidate) => ({
        ...scope,
        ...candidate,
        evidenceScanOrder: scanOrder,
        originalKey: createHash('sha256').update(candidate.rule).digest('hex'),
      })).sort((a, b) => a.originalKey.localeCompare(b.originalKey));
      await this.db.insert(conventions).values(values).onConflictDoUpdate({
        target: [conventions.workspaceId, conventions.repoId, conventions.originalKey],
        set: {
          evidencePath: sql`excluded.evidence_path`,
          evidenceSnippet: sql`excluded.evidence_snippet`,
          evidenceStartLine: sql`excluded.evidence_start_line`,
          evidenceEndLine: sql`excluded.evidence_end_line`,
          evidenceSha: sql`excluded.evidence_sha`,
          confidence: sql`excluded.confidence`,
          evidenceScanOrder: scanOrder,
        },
        setWhere: or(isNull(conventions.evidenceScanOrder), lt(conventions.evidenceScanOrder, scanOrder)),
      });
    }
    return this.list(scope);
  }

  async update(scope: RepoScope, id: string, patch: CandidatePatch) {
    const [row] = await this.db.update(conventions).set(patch)
      .where(and(scopeCondition(scope), eq(conventions.id, id))).returning();
    return row;
  }

  createSkill(scope: RepoScope, { candidateIds, ...content }: ConventionSkillDraft) {
    return this.db.transaction(async (tx) => {
      // Hold selected decisions stable until v1 and its current row commit.
      const accepted = await tx.select({ path: conventions.evidencePath }).from(conventions)
        .where(and(scopeCondition(scope), inArray(conventions.id, candidateIds), eq(conventions.status, 'accepted')))
        .orderBy(asc(conventions.originalKey), asc(conventions.id)).for('share');
      if (accepted.length !== candidateIds.length) return undefined;

      const evidenceFiles = [...new Set(accepted.flatMap(({ path }) => path ? [path] : []))];
      return createSkillWithVersion(tx, scope.workspaceId, {
        ...content, type: 'convention', source: 'extracted', evidenceFiles,
      });
    });
  }
}
