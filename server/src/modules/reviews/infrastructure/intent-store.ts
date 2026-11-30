import { and, eq, lt, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.js';
import { prIntent, prIntentUsage, pullRequests } from '../../../db/schema.js';
import type { IntentRevision, StoredIntent } from '../application/intent-launch.js';
import { INTENT_PROMPT_VERSION, type IntentCache } from '../application/prepare-intent.js';
import type { IntentSnapshot, IntentUsage } from '../domain/intent.js';
import { digest } from './intent-fingerprint.js';

function fingerprint(pull: IntentRevision) {
  return digest(JSON.stringify([pull.title, pull.body, pull.branch, pull.base, pull.headSha, pull.baseSha, pull.linkedIssueNumber]));
}

type IntentRow = typeof prIntent.$inferSelect;

function toSnapshot(row: IntentRow): IntentSnapshot {
  return {
    status: row.status, intent: row.intent, in_scope: row.inScope, out_of_scope: row.outOfScope,
    confidence: row.confidence, reason: row.reason,
    sources: row.sources, risk_areas: row.riskAreas,
    revision: row.headSha ? { head_sha: row.headSha, base_sha: row.baseSha } : null,
    generated_at: row.generatedAt?.toISOString() ?? null, provider: row.provider, model: row.model,
  };
}

export class IntentStore {
  constructor(private db: Db) {}

  async begin(workspaceId: string, prId: string): Promise<number | undefined> {
    const [row] = await this.db.update(pullRequests)
      .set({ intentAttempt: sql`${pullRequests.intentAttempt} + 1` })
      .where(this.scope(workspaceId, prId))
      .returning({ attempt: pullRequests.intentAttempt });
    return row?.attempt;
  }

  private scope(workspaceId: string, prId: string) {
    return and(eq(pullRequests.workspaceId, workspaceId), eq(pullRequests.id, prId));
  }

  private async read(workspaceId: string, prId: string) {
    const [row] = await this.db.select({ pull: pullRequests, intent: prIntent, modelCall: prIntentUsage.modelCall })
      .from(pullRequests)
      .leftJoin(prIntent, eq(pullRequests.id, prIntent.prId))
      .leftJoin(prIntentUsage, and(eq(prIntentUsage.prId, pullRequests.id), eq(prIntentUsage.attempt, prIntent.attempt)))
      .where(this.scope(workspaceId, prId));
    return row;
  }

  async find(workspaceId: string, prId: string): Promise<StoredIntent | undefined> {
    const row = await this.read(workspaceId, prId);
    if (!row) return undefined;
    return {
      pullFingerprint: fingerprint(row.pull),
      intentFingerprint: row.intent?.metadataFingerprint ?? null,
      snapshot: row.intent ? toSnapshot(row.intent) : null,
      modelCall: row.modelCall,
    };
  }

  async cache(workspaceId: string, prId: string): Promise<IntentCache | undefined> {
    const stored = await this.read(workspaceId, prId);
    const row = stored?.intent;
    if (!row?.baseFingerprint || !row.inputFingerprint || !row.selectedSources) return;
    return {
      baseFingerprint: row.baseFingerprint, fingerprint: row.inputFingerprint, selected: row.selectedSources,
      snapshot: toSnapshot(row), versions: row.sourceVersions ?? {}, discoveredLinks: row.discoveredLinks,
      modelCall: stored?.modelCall,
    };
  }

  async finish(
    workspaceId: string, prId: string, attempt: number, revision: IntentRevision,
    snapshot: IntentSnapshot, cache?: IntentCache, usage?: IntentUsage,
  ) {
    if (usage) {
      await this.db.insert(prIntentUsage).values({
        prId, workspaceId, attempt, costUsd: usage.costUsd, costSource: usage.costSource, modelCall: usage.modelCall,
      }).onConflictDoNothing();
    }
    await this.db.transaction(async (tx) => {
      const [pull] = await tx.select().from(pullRequests).where(this.scope(workspaceId, prId)).for('update');
      if (!pull) return;
      if (pull.intentAttempt !== attempt || fingerprint(pull) !== fingerprint(revision)) return;
      const values = {
        intent: snapshot.intent, inScope: snapshot.in_scope, outOfScope: snapshot.out_of_scope,
        status: snapshot.status, confidence: snapshot.confidence, reason: snapshot.reason,
        sources: snapshot.sources, riskAreas: snapshot.risk_areas, sourceVersions: cache?.versions ?? null,
        headSha: snapshot.revision?.head_sha, baseSha: snapshot.revision?.base_sha,
        metadataFingerprint: fingerprint(revision),
        baseFingerprint: cache?.baseFingerprint ?? null, inputFingerprint: cache?.fingerprint ?? null,
        selectedSources: cache?.selected ?? null, discoveredLinks: cache?.discoveredLinks ?? null,
        provider: snapshot.provider, model: snapshot.model, promptVersion: INTENT_PROMPT_VERSION,
        generatedAt: snapshot.generated_at ? new Date(snapshot.generated_at) : null, attempt,
      };
      await tx.insert(prIntent).values({ prId, ...values }).onConflictDoUpdate({
        target: prIntent.prId, set: values, setWhere: lt(prIntent.attempt, attempt),
      });
    });
  }
}
