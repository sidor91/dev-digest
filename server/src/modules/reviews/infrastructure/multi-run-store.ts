import { FindingRecord } from '@devdigest/shared';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.js';
import type { AgentRow } from '../../../db/rows.js';
import * as t from '../../../db/schema.js';
import { findingRowToDto, type ReviewDtoFinding } from '../helpers.js';
import type { ReadLog, StoredMultiRun, StoredMultiRunRun } from '../application/multi-run.js';

/**
 * Postgres reads of multi-runs (plan T6). Every query is scoped to the
 * workspace, and only the agent runs linked to the multi-run, with their own
 * reviews and findings, are read: findings of other runs on the same pull
 * request never reach the clustering (AC-23).
 */
export function createMultiRunStore(db: Db) {
  return {
    /** The workspace's agents among `ids`, enabled or not (AC-4, AC-7). Ids must be UUIDs. */
    async findAgents(workspaceId: string, ids: string[]): Promise<AgentRow[]> {
      if (ids.length === 0) return [];
      return db.select().from(t.agents).where(and(eq(t.agents.workspaceId, workspaceId), inArray(t.agents.id, ids)));
    },

    async pullExists(workspaceId: string, prId: string): Promise<boolean> {
      const [row] = await db.select({ id: t.pullRequests.id }).from(t.pullRequests)
        .where(and(eq(t.pullRequests.workspaceId, workspaceId), eq(t.pullRequests.id, prId)));
      return Boolean(row);
    },

    /** Newest first by launch time; the id breaks a tie so the answer is stable. */
    async latestId(workspaceId: string, prId: string): Promise<string | undefined> {
      const [row] = await db.select({ id: t.multiAgentRuns.id }).from(t.multiAgentRuns)
        .where(and(eq(t.multiAgentRuns.workspaceId, workspaceId), eq(t.multiAgentRuns.prId, prId)))
        .orderBy(desc(t.multiAgentRuns.ranAt), desc(t.multiAgentRuns.id))
        .limit(1);
      return row?.id;
    },

    /**
     * The multi-run, its remaining agent runs in request order, and their reviews and findings.
     * A finding the wire contract cannot describe (e.g. a category outside the enum) is left out
     * with a warning, so one bad row does not fail the whole read.
     */
    async load(workspaceId: string, id: string, log?: ReadLog): Promise<StoredMultiRun<ReviewDtoFinding> | undefined> {
      const [multi] = await db.select({
        id: t.multiAgentRuns.id,
        prId: t.multiAgentRuns.prId,
        ranAt: t.multiAgentRuns.ranAt,
        prNumber: t.pullRequests.number,
        prTitle: t.pullRequests.title,
      }).from(t.multiAgentRuns)
        .innerJoin(t.pullRequests, eq(t.pullRequests.id, t.multiAgentRuns.prId))
        .where(and(eq(t.multiAgentRuns.id, id), eq(t.multiAgentRuns.workspaceId, workspaceId)));
      if (!multi) return undefined;

      const trace = t.runTraces.trace;
      const runs = await db.select({
        run: t.agentRuns,
        agentName: t.agents.name,
        traceAgentName: sql<string | null>`${trace} -> 'config' ->> 'agent'`,
        modelCallCount: sql<number>`case when jsonb_typeof(${trace} -> 'model_calls') = 'array'
          then jsonb_array_length(${trace} -> 'model_calls') else 0 end`.mapWith(Number),
        intentCacheHit: sql<boolean | null>`(${trace} -> 'intent' ->> 'cache_hit')::boolean`,
        intentCost: sql<number | null>`(${trace} -> 'intent' ->> 'cost_usd')::double precision`,
        hasIntent: sql<boolean>`jsonb_typeof(${trace} -> 'intent') = 'object'`,
      }).from(t.agentRuns)
        .leftJoin(t.agents, eq(t.agents.id, t.agentRuns.agentId))
        .leftJoin(t.runTraces, eq(t.runTraces.runId, t.agentRuns.id))
        .where(and(eq(t.agentRuns.multiRunId, id), eq(t.agentRuns.workspaceId, workspaceId)))
        .orderBy(asc(t.agentRuns.multiRunPosition), asc(t.agentRuns.ranAt), asc(t.agentRuns.id));

      const runIds = runs.map(({ run }) => run.id);
      const reviews = runIds.length === 0 ? [] : await db.select().from(t.reviews)
        .where(and(eq(t.reviews.workspaceId, workspaceId), inArray(t.reviews.runId, runIds)))
        .orderBy(asc(t.reviews.createdAt));
      const reviewIds = reviews.map(({ id: reviewId }) => reviewId);
      const findings = reviewIds.length === 0 ? [] : await db.select().from(t.findings)
        .where(inArray(t.findings.reviewId, reviewIds))
        .orderBy(asc(t.findings.startLine), asc(t.findings.id));

      const reviewOf = new Map<string, (typeof reviews)[number]>();
      for (const review of reviews) if (review.runId && !reviewOf.has(review.runId)) reviewOf.set(review.runId, review);
      const runOfReview = new Map(reviews.map((review) => [review.id, review.runId]));
      const findingsOf = new Map<string, ReviewDtoFinding[]>();
      for (const finding of findings) {
        const runId = runOfReview.get(finding.reviewId);
        if (!runId) continue;
        const list = findingsOf.get(runId) ?? [];
        const dto = findingRowToDto(finding);
        const valid = FindingRecord.safeParse(dto);
        if (valid.success) list.push(dto);
        else log?.warn({ multiRunId: id, findingId: finding.id, issues: valid.error.issues.map(({ path, message }) => `${path.join('.')}: ${message}`) }, 'multi-run read left out a finding outside the contract');
        findingsOf.set(runId, list);
      }

      return {
        id: multi.id,
        pr_id: multi.prId,
        pr_number: multi.prNumber,
        pr_title: multi.prTitle,
        ran_at: multi.ranAt,
        runs: runs.map(({ run, agentName, traceAgentName, modelCallCount, intentCacheHit, intentCost, hasIntent }):
          StoredMultiRunRun<ReviewDtoFinding> => {
          const review = reviewOf.get(run.id);
          return {
            run_id: run.id,
            agent_id: run.agentId,
            agent_name: agentName ?? null,
            trace_agent_name: traceAgentName,
            provider: run.provider,
            model: run.model,
            status: run.status,
            verdict: review?.verdict ?? null,
            score: review?.score ?? run.score,
            summary: review?.summary ?? null,
            duration_ms: run.durationMs,
            tokens_in: run.tokensIn,
            tokens_out: run.tokensOut,
            cost_usd: run.costUsd,
            cost_source: run.costSource,
            error: run.error,
            finished_at: run.finishedAt,
            model_call_count: modelCallCount,
            intent: hasIntent ? { cache_hit: intentCacheHit === true, cost_usd: intentCost } : null,
            findings: findingsOf.get(run.id) ?? [],
          };
        }),
      };
    },
  };
}

export type MultiRunStore = ReturnType<typeof createMultiRunStore>;
