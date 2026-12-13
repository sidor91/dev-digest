import { and, asc, eq } from 'drizzle-orm';
import type { Db } from '../../../db/client.js';
import * as t from '../../../db/schema.js';
import type { RunConfig } from '../application/ports.js';

/**
 * The agent configuration a run copies (AC-23): provider, model, system
 * prompt, strategy, version, and the enabled linked skills that are enabled
 * themselves, in link order, with id, name, version and text. A skill with an
 * empty body is left out, as the review run snapshot does
 * (`snapshotRunInputs` in `reviews/repository/run.repo.ts`), so the copied
 * skills are exactly the texts the model gets (server INSIGHTS 2026-11-27).
 *
 * `lock` takes a row lock on the agent, so concurrent run starts of one agent
 * assign dataset numbers one after another. Undefined when the agent is not
 * in the workspace; `name` is the agent's current name.
 */
export async function readAgentRunConfig(
  db: Pick<Db, 'select'>,
  workspaceId: string,
  agentId: string,
  lock = false,
): Promise<{ name: string; config: RunConfig } | undefined> {
  const query = db
    .select({
      name: t.agents.name,
      version: t.agents.version,
      provider: t.agents.provider,
      model: t.agents.model,
      systemPrompt: t.agents.systemPrompt,
      strategy: t.agents.strategy,
    })
    .from(t.agents)
    .where(and(eq(t.agents.id, agentId), eq(t.agents.workspaceId, workspaceId)));
  const [agent] = lock ? await query.for('update') : await query;
  if (!agent) return undefined;

  const skills = await db
    .select({ id: t.skills.id, name: t.skills.name, version: t.skills.version, body: t.skills.body })
    .from(t.agentSkills)
    .innerJoin(t.skills, eq(t.skills.id, t.agentSkills.skillId))
    .where(
      and(
        eq(t.agentSkills.agentId, agentId),
        eq(t.skills.workspaceId, workspaceId),
        eq(t.agentSkills.enabled, true),
        eq(t.skills.enabled, true),
      ),
    )
    .orderBy(asc(t.agentSkills.order), asc(t.skills.id));

  return {
    name: agent.name,
    config: {
      agent_version: agent.version,
      provider: agent.provider,
      model: agent.model,
      system_prompt: agent.systemPrompt,
      strategy: agent.strategy,
      skills: skills.filter((skill) => skill.body.trim()),
    },
  };
}
