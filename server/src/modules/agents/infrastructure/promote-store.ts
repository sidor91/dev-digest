import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.js';
import type { AgentRow } from '../../../db/rows.js';
import { agents, agentSkills, agentVersions, skills } from '../../../db/schema.js';
import type {
  AgentConfigPromoter,
  PromoteCheck,
  PromoteConfigResult,
  PromotedAgent,
  PromotedConfig,
} from '../application/promote-config.js';
import { agentVersionConfig } from '../repository.js';

function toPromotedAgent(row: AgentRow): PromotedAgent {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    provider: row.provider,
    model: row.model,
    system_prompt: row.systemPrompt,
    output_schema: row.outputSchema ?? null,
    enabled: row.enabled,
    version: row.version,
    strategy: row.strategy,
    ci_fail_on: row.ciFailOn,
    repo_intel: row.repoIntel,
  };
}

/**
 * A Drizzle query error lists every query parameter, and the API answers an
 * unexpected error with its message, so the agent's prompt would reach the
 * 500 body and the log (server INSIGHTS 2026-12-13). Keep only the SQLSTATE
 * and constraint of the PostgreSQL error Drizzle wraps in `cause`.
 */
function withoutParameters(error: unknown): Error {
  const cause = (error as { cause?: { code?: unknown; constraint_name?: unknown } }).cause;
  const code = typeof cause?.code === 'string' ? cause.code : 'unknown';
  const constraint = typeof cause?.constraint_name === 'string' ? `, constraint ${cause.constraint_name}` : '';
  return new Error(`Promoting the agent configuration failed (SQLSTATE ${code}${constraint})`);
}

/**
 * Promote in one transaction (EP AC-53): lock the agent row and the config's
 * skills (`for key share`, as the skill link store does), let `check` decide
 * over the locked state, then update the agent one version up, replace its
 * links with the config's skills in order, enabled, and snapshot the new
 * version. Any failure rolls back every step.
 */
export function createAgentConfigPromoter(db: Db): AgentConfigPromoter {
  return {
    async promote(workspaceId, agentId, config, check) {
      try {
        return await db.transaction((tx) => promoteIn(tx, workspaceId, agentId, config, check));
      } catch (error) {
        throw withoutParameters(error);
      }
    },
  };
}

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

async function promoteIn(
  tx: Tx,
  workspaceId: string,
  agentId: string,
  config: PromotedConfig,
  check: PromoteCheck,
): Promise<PromoteConfigResult> {
  const [locked] = await tx
    .select({
      provider: agents.provider,
      model: agents.model,
      system_prompt: agents.systemPrompt,
      strategy: agents.strategy,
    })
    .from(agents)
    .where(and(eq(agents.workspaceId, workspaceId), eq(agents.id, agentId)))
    .for('update');
  if (!locked) return { kind: 'agent_not_found' };

  const skillIds = config.skills.map((skill) => skill.id);
  // Hold the config's skills until the new links commit, so a skill deleted
  // concurrently cannot slip between the check and the link insert.
  const existing =
    skillIds.length === 0
      ? []
      : await tx
          .select({ id: skills.id })
          .from(skills)
          .where(and(eq(skills.workspaceId, workspaceId), inArray(skills.id, skillIds)))
          .orderBy(asc(skills.id))
          .for('key share');
  const links = await tx
    .select({ skill_id: agentSkills.skillId, enabled: agentSkills.enabled })
    .from(agentSkills)
    .where(eq(agentSkills.agentId, agentId))
    .orderBy(asc(agentSkills.order), asc(agentSkills.skillId));
  const existingIds = new Set(existing.map((skill) => skill.id));
  switch (check(config, { ...locked, links }, existingIds)) {
    case 'skill_missing':
      return { kind: 'skill_missing', skill_ids: skillIds.filter((id) => !existingIds.has(id)) };
    case 'already_current':
      return { kind: 'already_current' };
    case 'available':
      break;
  }

  const [row] = await tx
    .update(agents)
    .set({
      provider: config.provider,
      model: config.model,
      systemPrompt: config.system_prompt,
      strategy: config.strategy,
      version: sql`${agents.version} + 1`,
    })
    .where(eq(agents.id, agentId))
    .returning();
  await tx.delete(agentSkills).where(eq(agentSkills.agentId, agentId));
  if (skillIds.length > 0) {
    await tx.insert(agentSkills).values(skillIds.map((skillId, order) => ({ agentId, skillId, order, enabled: true })));
  }
  // A plain insert: a stale snapshot of this version fails the Promote instead of standing for it.
  await tx.insert(agentVersions).values({ agentId, version: row!.version, configJson: agentVersionConfig(row!, skillIds) });
  return { kind: 'promoted', agent: toPromotedAgent(row!) };
}
