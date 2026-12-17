import { and, asc, desc, eq, gte, isNotNull, lte, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import * as t from '../../db/schema.js';
import type { CiFailOn, Provider, ReviewStrategy } from '@devdigest/shared';
import { DEFAULT_AGENT_DESCRIPTION, INITIAL_AGENT_VERSION } from './constants.js';
import { isConfigChange } from './helpers.js';

/**
 * A2 — agents data-access. Owns `agents`, `agent_versions`, and the
 * `agent_skills` link table (shared with A1's skills repository, but A2 owns the
 * agent side: link/reorder/list for an agent). Workspace-scoped throughout.
 */

import type { AgentRow, AgentVersionRow } from '../../db/rows.js';
export type { AgentRow, AgentVersionRow };

export interface InsertAgent {
  workspaceId: string;
  name: string;
  description?: string;
  provider: Provider;
  model: string;
  systemPrompt: string;
  outputSchema?: unknown;
  strategy?: ReviewStrategy;
  ciFailOn?: CiFailOn;
  repoIntel?: boolean;
  enabled?: boolean;
  createdBy?: string | null;
}

export interface UpdateAgent {
  name?: string;
  description?: string;
  provider?: Provider;
  model?: string;
  systemPrompt?: string;
  outputSchema?: unknown;
  strategy?: ReviewStrategy;
  ciFailOn?: CiFailOn;
  repoIntel?: boolean;
  enabled?: boolean;
}

/**
 * The `agent_versions.config_json` snapshot of an agent row and its linked
 * skill ids in link order. Every writer of agent versions uses it, so all
 * snapshots have the same keys.
 */
export function agentVersionConfig(row: AgentRow, skillIds: readonly string[]) {
  return {
    provider: row.provider,
    model: row.model,
    system_prompt: row.systemPrompt,
    output_schema: row.outputSchema,
    strategy: row.strategy,
    ci_fail_on: row.ciFailOn,
    repo_intel: row.repoIntel,
    skills: [...skillIds],
  };
}

export class AgentsRepository {
  constructor(private db: Db) {}

  async list(workspaceId: string) {
    const recentRuns = this.db.$with('recent_agent_runs').as(
      this.db.select({ id: t.agentRuns.id, agentId: t.agentRuns.agentId, costUsd: t.agentRuns.costUsd })
        .from(t.agentRuns)
        .where(and(
          eq(t.agentRuns.workspaceId, workspaceId),
          eq(t.agentRuns.status, 'done'),
          gte(t.agentRuns.ranAt, sql`now() - interval '7 days'`),
        )),
    );
    // Aggregate runs and decisions separately so findings cannot multiply a run's cost.
    const runStats = this.db.$with('agent_run_stats').as(
      this.db.select({
        agentId: recentRuns.agentId,
        runs: sql<number>`count(*)::integer`.as('runs'),
        avgCost: sql<number | null>`avg(${recentRuns.costUsd})`.as('avg_cost'),
      }).from(recentRuns).groupBy(recentRuns.agentId),
    );
    const decisions = this.db.$with('agent_decisions').as(
      this.db.select({
        agentId: recentRuns.agentId,
        acceptRate: sql<number | null>`
          count(${t.findings.acceptedAt})::float8 /
          nullif(count(*) filter (where ${t.findings.acceptedAt} is not null or ${t.findings.dismissedAt} is not null), 0)
        `.as('accept_rate'),
      }).from(recentRuns)
        .innerJoin(t.reviews, and(eq(t.reviews.runId, recentRuns.id), eq(t.reviews.workspaceId, workspaceId)))
        .innerJoin(t.findings, eq(t.findings.reviewId, t.reviews.id))
        .groupBy(recentRuns.agentId),
    );
    const enabledSkills = this.db.$with('enabled_agent_skills').as(
      this.db.select({
        agentId: t.agentSkills.agentId,
        count: sql<number>`count(*)::integer`.as('skill_count'),
      }).from(t.agentSkills)
        .innerJoin(t.skills, eq(t.skills.id, t.agentSkills.skillId))
        .innerJoin(t.agents, eq(t.agents.id, t.agentSkills.agentId))
        .where(and(
          eq(t.agents.workspaceId, workspaceId),
          eq(t.skills.workspaceId, workspaceId),
          eq(t.agentSkills.enabled, true),
          eq(t.skills.enabled, true),
        ))
        .groupBy(t.agentSkills.agentId),
    );

    return this.db.with(recentRuns, runStats, decisions, enabledSkills).select({
      agent: t.agents,
      enabledSkillCount: sql<number>`coalesce(${enabledSkills.count}, 0)`,
      runs: sql<number>`coalesce(${runStats.runs}, 0)`,
      acceptRate: decisions.acceptRate,
      avgCost: runStats.avgCost,
    }).from(t.agents)
      .leftJoin(enabledSkills, eq(enabledSkills.agentId, t.agents.id))
      .leftJoin(runStats, eq(runStats.agentId, t.agents.id))
      .leftJoin(decisions, eq(decisions.agentId, t.agents.id))
      .where(eq(t.agents.workspaceId, workspaceId));
  }

  /**
   * Per agent of the workspace, its last `limit` `done` studio runs
   * (`source = local`) on any pull request, newest first (`ran_at desc, id
   * desc`). CI runs and runs recorded in another workspace are left out.
   */
  async recentLocalDoneRuns(workspaceId: string, limit: number) {
    const ranked = this.db.$with('ranked_local_runs').as(
      this.db.select({
        agentId: t.agentRuns.agentId,
        durationMs: t.agentRuns.durationMs,
        costUsd: t.agentRuns.costUsd,
        ranAt: t.agentRuns.ranAt,
        id: t.agentRuns.id,
        rank: sql<number>`row_number() over (
          partition by ${t.agentRuns.agentId} order by ${t.agentRuns.ranAt} desc, ${t.agentRuns.id} desc
        )`.as('rank'),
      }).from(t.agentRuns)
        .where(and(
          eq(t.agentRuns.workspaceId, workspaceId),
          eq(t.agentRuns.status, 'done'),
          eq(t.agentRuns.source, 'local'),
          isNotNull(t.agentRuns.agentId),
        )),
    );
    return this.db.with(ranked).select({
      agentId: sql<string>`${ranked.agentId}`,
      durationMs: ranked.durationMs,
      costUsd: ranked.costUsd,
    }).from(ranked)
      .where(lte(ranked.rank, limit))
      .orderBy(ranked.agentId, desc(ranked.ranAt), desc(ranked.id));
  }

  async listEnabled(workspaceId: string): Promise<AgentRow[]> {
    return this.db
      .select()
      .from(t.agents)
      .where(and(eq(t.agents.workspaceId, workspaceId), eq(t.agents.enabled, true)));
  }

  async getById(workspaceId: string, id: string): Promise<AgentRow | undefined> {
    const [row] = await this.db
      .select()
      .from(t.agents)
      .where(and(eq(t.agents.workspaceId, workspaceId), eq(t.agents.id, id)));
    return row;
  }

  /** Delete an agent (scoped to workspace). Versions/skill-links cascade;
   *  agent_runs keep their history with agent_id set null. Returns false if
   *  no such agent existed in the workspace. */
  async deleteById(workspaceId: string, id: string): Promise<boolean> {
    const rows = await this.db
      .delete(t.agents)
      .where(and(eq(t.agents.workspaceId, workspaceId), eq(t.agents.id, id)))
      .returning({ id: t.agents.id });
    return rows.length > 0;
  }

  /** Insert an agent AND record version 1 in agent_versions (immutable snapshot). */
  async insert(values: InsertAgent): Promise<AgentRow> {
    const [row] = await this.db
      .insert(t.agents)
      .values({
        workspaceId: values.workspaceId,
        name: values.name,
        description: values.description ?? DEFAULT_AGENT_DESCRIPTION,
        provider: values.provider,
        model: values.model,
        systemPrompt: values.systemPrompt,
        outputSchema: (values.outputSchema as object | undefined) ?? null,
        ...(values.strategy !== undefined ? { strategy: values.strategy } : {}),
        ...(values.ciFailOn !== undefined ? { ciFailOn: values.ciFailOn } : {}),
        ...(values.repoIntel !== undefined ? { repoIntel: values.repoIntel } : {}),
        enabled: values.enabled ?? true,
        version: INITIAL_AGENT_VERSION,
        createdBy: values.createdBy ?? null,
      })
      .returning();
    await this.snapshotVersion(row!, INITIAL_AGENT_VERSION);
    return row!;
  }

  /**
   * Update an agent. Any config change bumps the version and snapshots the new
   * config into agent_versions (reproducibility for eval).
   */
  async update(
    workspaceId: string,
    id: string,
    patch: UpdateAgent,
  ): Promise<AgentRow | undefined> {
    const existing = await this.getById(workspaceId, id);
    if (!existing) return undefined;

    // A config-affecting change (anything except just toggling enabled) bumps version.
    const configChanged = isConfigChange(existing, patch);
    const nextVersion = configChanged ? existing.version + 1 : existing.version;

    const [row] = await this.db
      .update(t.agents)
      .set({
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.description !== undefined ? { description: patch.description } : {}),
        ...(patch.provider !== undefined ? { provider: patch.provider } : {}),
        ...(patch.model !== undefined ? { model: patch.model } : {}),
        ...(patch.systemPrompt !== undefined ? { systemPrompt: patch.systemPrompt } : {}),
        ...(patch.outputSchema !== undefined
          ? { outputSchema: patch.outputSchema as object }
          : {}),
        ...(patch.strategy !== undefined ? { strategy: patch.strategy } : {}),
        ...(patch.ciFailOn !== undefined ? { ciFailOn: patch.ciFailOn } : {}),
        ...(patch.repoIntel !== undefined ? { repoIntel: patch.repoIntel } : {}),
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
        ...(configChanged ? { version: nextVersion } : {}),
      })
      .where(and(eq(t.agents.workspaceId, workspaceId), eq(t.agents.id, id)))
      .returning();

    if (configChanged && row) await this.snapshotVersion(row, nextVersion);
    return row;
  }

  private async snapshotVersion(row: AgentRow, version: number): Promise<void> {
    const skills = await this.skillIdsForAgent(row.id);
    await this.db
      .insert(t.agentVersions)
      .values({ agentId: row.id, version, configJson: agentVersionConfig(row, skills) })
      .onConflictDoNothing();
  }

  // ---- agent_versions (immutable config snapshots) ------------------------

  /** All config snapshots for an agent, newest version first. */
  async listVersions(agentId: string): Promise<AgentVersionRow[]> {
    return this.db
      .select()
      .from(t.agentVersions)
      .where(eq(t.agentVersions.agentId, agentId))
      .orderBy(desc(t.agentVersions.version));
  }

  /** A single config snapshot, or undefined if that version was never recorded. */
  async getVersion(agentId: string, version: number): Promise<AgentVersionRow | undefined> {
    const [row] = await this.db
      .select()
      .from(t.agentVersions)
      .where(and(eq(t.agentVersions.agentId, agentId), eq(t.agentVersions.version, version)));
    return row;
  }

  private async skillIdsForAgent(agentId: string): Promise<string[]> {
    const links = await this.db
      .select({ skillId: t.agentSkills.skillId })
      .from(t.agentSkills)
      .where(eq(t.agentSkills.agentId, agentId))
      .orderBy(asc(t.agentSkills.order), asc(t.agentSkills.skillId));
    return links.map((link) => link.skillId);
  }
}
