import { and, asc, eq, inArray } from 'drizzle-orm';
import { MAX_SKILL_ORDER, type AgentSkillStore, type SkillLink, type SkillLinkResult } from '../application/skill-links.js';
import type { Db } from '../../../db/client.js';
import { agents, agentSkills, skills } from '../../../db/schema.js';

export function createAgentSkillStore(db: Db): AgentSkillStore {
  const agentScope = (workspaceId: string, agentId: string) =>
    and(eq(agents.workspaceId, workspaceId), eq(agents.id, agentId));

  async function readLinks(reader: Pick<Db, 'select'>, workspaceId: string, agentId: string) {
    return reader
      .select({
        agentId: agents.id,
        skillId: skills.id,
        order: agentSkills.order,
        enabled: agentSkills.enabled,
      })
      .from(agents)
      .leftJoin(agentSkills, eq(agentSkills.agentId, agents.id))
      .leftJoin(skills, and(eq(skills.id, agentSkills.skillId), eq(skills.workspaceId, workspaceId)))
      .where(agentScope(workspaceId, agentId))
      .orderBy(asc(agentSkills.order), asc(skills.id));
  }

  function toLinks(rows: Awaited<ReturnType<typeof readLinks>>): SkillLink[] {
    return rows.flatMap(({ agentId, skillId, order, enabled }) =>
      skillId !== null && order !== null && enabled !== null
        ? [{ agentId, skillId, order, enabled }]
        : [],
    );
  }

  return {
    async list(workspaceId, agentId) {
      const rows = await readLinks(db, workspaceId, agentId);
      return rows.length ? { kind: 'ok', links: toLinks(rows) } : { kind: 'agent-not-found' };
    },

    async update(workspaceId, agentId, change) {
      return db.transaction(async (tx): Promise<SkillLinkResult> => {
        const [agent] = await tx
          .select({ id: agents.id })
          .from(agents)
          .where(agentScope(workspaceId, agentId))
          .for('update');
        if (!agent) return { kind: 'agent-not-found' };

        const skillIds = change.kind === 'replace' ? change.skills.map((link) => link.skillId) : [change.skillId];
        if (skillIds.length > 0) {
          // Hold the referenced rows until the replacement commits so catalog deletion
          // cannot invalidate a successful workspace check.
          const available = await tx
            .select({ id: skills.id })
            .from(skills)
            .where(and(eq(skills.workspaceId, workspaceId), inArray(skills.id, skillIds)))
            .orderBy(asc(skills.id))
            .for('key share');
          if (available.length !== skillIds.length) return { kind: 'unknown-skill' };
        }

        const existing = toLinks(await readLinks(tx, workspaceId, agentId));
        const existingById = new Map(existing.map((link) => [link.skillId, link]));
        async function replaceLinks(links: { skillId: string; enabled?: boolean }[]) {
          await tx.delete(agentSkills).where(eq(agentSkills.agentId, agentId));
          if (links.length > 0) {
            await tx.insert(agentSkills).values(
              links.map(({ skillId, enabled }, order) => ({
                agentId, skillId, order, enabled: enabled ?? existingById.get(skillId)?.enabled ?? true,
              })),
            );
          }
        }

        if (change.kind === 'replace') {
          await replaceLinks(change.skills);
        } else {
          const { skillId, enabled } = change;
          const previous = existingById.get(skillId);
          const previousOrder = enabled === undefined ? undefined : previous?.order;
          const order = change.order ?? previousOrder ?? ((existing.at(-1)?.order ?? -1) + 1);

          if (order > MAX_SKILL_ORDER) {
            // A legacy caller may have used the entire integer range. Preserve
            // relative order when making room for an appended link.
            await replaceLinks([...existing.filter((link) => link.skillId !== skillId), { skillId, enabled }]);
          } else {
            const state = { order, enabled: enabled ?? previous?.enabled ?? true };
            await tx
              .insert(agentSkills)
              .values({ agentId, skillId, ...state })
              .onConflictDoUpdate({
                target: [agentSkills.agentId, agentSkills.skillId],
                set: state,
              });
          }
        }
        return { kind: 'ok', links: toLinks(await readLinks(tx, workspaceId, agentId)) };
      });
    },
  };
}
