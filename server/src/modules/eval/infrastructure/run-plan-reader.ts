import { and, asc, count, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.js';
import { agents, evalCases, evalRunResults, evalRuns } from '../../../db/schema.js';
import type { PlannedAgent, RunPlanReader } from '../application/run-plan.js';
import type { CostSample } from '../domain/estimate.js';

const ACTIVE = ['queued', 'running'] as const;

/**
 * Reads the agents of a workspace with what a run confirmation and "Run all
 * agents" need (AC-22, AC-60): enabled, case count, whether a run is active,
 * and the case-trials of the latest succeeded run whose cost is known. Every
 * query is scoped to the workspace. "Latest" is by finish time, then start
 * time and id.
 */
export class DrizzleRunPlanReader implements RunPlanReader {
  constructor(private readonly db: Db) {}

  async agent(workspaceId: string, agentId: string): Promise<PlannedAgent | undefined> {
    const [agent] = await this.plan(workspaceId, agentId);
    return agent;
  }

  agents(workspaceId: string): Promise<PlannedAgent[]> {
    return this.plan(workspaceId);
  }

  private async plan(workspaceId: string, agentId?: string): Promise<PlannedAgent[]> {
    const rows = await this.db
      .select({ id: agents.id, name: agents.name, enabled: agents.enabled })
      .from(agents)
      .where(and(eq(agents.workspaceId, workspaceId), agentId === undefined ? undefined : eq(agents.id, agentId)))
      .orderBy(asc(agents.name), asc(agents.id));
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.id);

    const [caseCounts, active, basisRuns] = await Promise.all([
      this.db
        .select({ agentId: evalCases.agentId, cases: count() })
        .from(evalCases)
        .where(and(eq(evalCases.workspaceId, workspaceId), inArray(evalCases.agentId, ids)))
        .groupBy(evalCases.agentId),
      this.db
        .select({ agentId: evalRuns.agentId })
        .from(evalRuns)
        .where(and(eq(evalRuns.workspaceId, workspaceId), inArray(evalRuns.agentId, ids), inArray(evalRuns.status, [...ACTIVE]))),
      this.db
        .selectDistinctOn([evalRuns.agentId], { agentId: evalRuns.agentId, runId: evalRuns.id })
        .from(evalRuns)
        .where(
          and(
            eq(evalRuns.workspaceId, workspaceId),
            inArray(evalRuns.agentId, ids),
            eq(evalRuns.status, 'succeeded'),
            isNotNull(evalRuns.costUsd),
          ),
        )
        .orderBy(evalRuns.agentId, sql`${evalRuns.finishedAt} desc nulls last`, desc(evalRuns.startedAt), desc(evalRuns.id)),
    ]);

    const samples = new Map<string, CostSample[]>(basisRuns.map((run) => [run.runId, []]));
    if (samples.size > 0) {
      const results = await this.db
        .select({ runId: evalRunResults.runId, status: evalRunResults.status, cost_usd: evalRunResults.costUsd })
        .from(evalRunResults)
        .where(inArray(evalRunResults.runId, [...samples.keys()]));
      for (const { runId, ...sample } of results) samples.get(runId)?.push(sample);
    }

    const casesOf = new Map(caseCounts.map((row) => [row.agentId, row.cases]));
    const activeAgents = new Set(active.map((row) => row.agentId));
    const basisOf = new Map(basisRuns.map((run) => [run.agentId, samples.get(run.runId) ?? []]));
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      enabled: row.enabled,
      case_count: casesOf.get(row.id) ?? 0,
      active: activeAgents.has(row.id),
      basis: basisOf.get(row.id) ?? null,
    }));
  }
}
