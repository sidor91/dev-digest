import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.js';
import { agentRuns, agents, agentSkills, findings, reviews, runTraces, skills, skillVersions } from '../../../db/schema.js';
import type { NewSkill, SkillPatch, SkillStats, SkillStore, SkillSummary } from '../application/skill-store.js';

type SkillInsert = NewSkill | (Omit<NewSkill, 'source' | 'type'> & {
  source: 'extracted';
  type: 'convention';
  evidenceFiles: string[];
});

export async function createSkillWithVersion(db: Pick<Db, 'insert'>, workspaceId: string, input: SkillInsert) {
  const [row] = await db.insert(skills).values({ workspaceId, ...input }).returning();
  if (!row) throw new Error('Skill insert returned no row');
  await db.insert(skillVersions).values({ skillId: row.id, version: row.version, body: row.body });
  return row;
}

type SkillChange = { patch: SkillPatch } | { restoreVersion: number };

function scope(workspaceId: string, skillId: string) {
  return and(eq(skills.workspaceId, workspaceId), eq(skills.id, skillId));
}

export class SkillsRepository implements SkillStore {
  constructor(private readonly db: Db) {}

  list(workspaceId: string) {
    return this.db.select().from(skills).where(eq(skills.workspaceId, workspaceId))
      .orderBy(asc(skills.name), asc(skills.id));
  }

  async get(workspaceId: string, skillId: string) {
    const [row] = await this.db.select().from(skills).where(scope(workspaceId, skillId));
    return row;
  }

  create(workspaceId: string, input: NewSkill) {
    return this.db.transaction((tx) => createSkillWithVersion(tx, workspaceId, input));
  }

  update(workspaceId: string, skillId: string, patch: SkillPatch) {
    return this.change(workspaceId, skillId, { patch });
  }

  restore(workspaceId: string, skillId: string, restoreVersion: number) {
    return this.change(workspaceId, skillId, { restoreVersion });
  }

  private change(workspaceId: string, skillId: string, change: SkillChange) {
    return this.db.transaction(async (tx) => {
      const where = scope(workspaceId, skillId);
      // Serialize body edits and restores per skill so each observes the latest version.
      const [current] = await tx.select().from(skills).where(where).for('update');
      if (!current) return undefined;

      let patch: SkillPatch;
      let appendSnapshot: boolean;
      if ('restoreVersion' in change) {
        if (change.restoreVersion === current.version) return current;
        const [snapshot] = await tx.select({ body: skillVersions.body }).from(skillVersions)
          .where(and(eq(skillVersions.skillId, skillId), eq(skillVersions.version, change.restoreVersion)));
        if (!snapshot) return undefined;
        patch = { body: snapshot.body };
        appendSnapshot = true;
      } else {
        patch = change.patch;
        appendSnapshot = patch.body !== undefined && patch.body !== current.body;
      }

      const version = appendSnapshot ? current.version + 1 : current.version;
      const [updated] = await tx.update(skills).set({ ...patch, version }).where(where).returning();
      if (!updated) throw new Error('Locked skill update returned no row');
      if (appendSnapshot) {
        await tx.insert(skillVersions).values({ skillId, version, body: updated.body });
      }
      return updated;
    });
  }

  async delete(workspaceId: string, skillId: string) {
    const [deleted] = await this.db.delete(skills).where(scope(workspaceId, skillId)).returning({ id: skills.id });
    return deleted !== undefined;
  }

  async versions(workspaceId: string, skillId: string) {
    const rows = await this.db.select({ snapshot: skillVersions }).from(skills)
      .leftJoin(skillVersions, eq(skillVersions.skillId, skills.id))
      .where(scope(workspaceId, skillId))
      .orderBy(desc(skillVersions.version));
    if (!rows.length) return undefined;
    return rows.flatMap(({ snapshot }) => snapshot ? [snapshot] : []);
  }

  summaries(workspaceId: string): Promise<SkillSummary[]> {
    return this.skillMetrics(workspaceId);
  }

  async stats(workspaceId: string, skillId: string): Promise<SkillStats | undefined> {
    const [stats] = await this.skillMetrics(workspaceId, skillId);
    return stats;
  }

  private async skillMetrics(workspaceId: string, skillId?: string) {
    const target = skillId ? scope(workspaceId, skillId) : eq(skills.workspaceId, workspaceId);
    const includeDetails = skillId !== undefined;

    // Use one snapshot for the denominator, attribution, findings and links.
    // An explicit null or empty Skills block overrides legacy skills_used.
    return this.db.execute<SkillStats & SkillSummary & Record<string, unknown>>(sql`
      with target as (
        select ${skills.id} as id, ${skills.enabled} as enabled
        from ${skills}
        where ${target}
      ), recent_runs as (
        select ${agentRuns.id} as id, ${agentRuns.skillsUsed} as skills_used
        from ${agentRuns}
        where ${agentRuns.workspaceId} = ${workspaceId}
          and ${agentRuns.status} = 'done'
          and ${agentRuns.ranAt} >= now() - interval '30 days'
      ), matching_runs as (
        select distinct recent_runs.id as run_id, target.id as skill_id
        from recent_runs
        cross join lateral jsonb_array_elements(
          case when jsonb_typeof(recent_runs.skills_used) = 'array' then recent_runs.skills_used else '[]'::jsonb end
        ) as used(skill)
        join target on target.id::text = used.skill->>'id'
        where not exists (
          select 1 from ${runTraces}
          where ${runTraces.runId} = recent_runs.id
            and ${runTraces.trace} #> '{prompt_assembly,skills}' in ('null'::jsonb, '""'::jsonb)
        )
      ), run_counts as (
        select skill_id, count(*)::integer as count from matching_runs group by skill_id
      ), matching_findings as (
        select skill_id, ${findings.category} as category,
               ${findings.acceptedAt} is not null as accepted,
               ${findings.acceptedAt} is not null or ${findings.dismissedAt} is not null as decided
        from matching_runs
        join ${reviews} on ${reviews.runId} = matching_runs.run_id and ${reviews.workspaceId} = ${workspaceId}
        join ${findings} on ${findings.reviewId} = ${reviews.id}
      ), finding_counts as (
        select skill_id, count(*)::integer as total,
               (count(*) filter (where accepted))::integer as accepted,
               (count(*) filter (where decided))::integer as decided
        from matching_findings group by skill_id
      ), category_counts as (
        select skill_id, category, count(*)::integer as count
        from matching_findings where ${includeDetails} group by skill_id, category
      ), linked_agents as (
        select target.id as skill_id,
               (count(*) filter (where target.enabled and ${agentSkills.enabled}))::integer as used_by,
               jsonb_agg(jsonb_build_object('id', ${agents.id}, 'name', ${agents.name}, 'enabled', ${agentSkills.enabled})
                         order by ${agents.name}, ${agents.id}) filter (where ${includeDetails}) as agents
        from target
        join ${agentSkills} on ${agentSkills.skillId} = target.id
        join ${agents} on ${agents.id} = ${agentSkills.agentId} and ${agents.workspaceId} = ${workspaceId}
        group by target.id
      )
      select
        target.id,
        coalesce(linked_agents.used_by, 0) as used_by,
        coalesce(linked_agents.agents, '[]'::jsonb) as agents,
        coalesce(run_counts.count, 0) as runs_30d,
        (select count(*)::integer from recent_runs) as workspace_runs_30d,
        coalesce(finding_counts.total, 0) as findings_30d,
        coalesce(finding_counts.accepted, 0) as accepted_30d,
        coalesce(finding_counts.decided, 0) as decided_30d,
        coalesce((
          select jsonb_agg(jsonb_build_object('category', category, 'count', count) order by category)
          from category_counts where category_counts.skill_id = target.id
        ), '[]'::jsonb) as categories
      from target
      left join linked_agents on linked_agents.skill_id = target.id
      left join run_counts on run_counts.skill_id = target.id
      left join finding_counts on finding_counts.skill_id = target.id
    `);
  }
}
