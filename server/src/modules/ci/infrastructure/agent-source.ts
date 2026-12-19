import { and, asc, eq } from 'drizzle-orm';
import type { Db } from '../../../db/client.js';
import { agentSkills, agents, repos, skills } from '../../../db/schema.js';
import type { CiAgent, CiAgentSource, CiRepo, CiSkill } from '../application/ports.js';

/**
 * The agent, repository and skills an export is generated from. Every read is
 * limited to the workspace: the CI tables' foreign keys only check that a row
 * exists, so a foreign agent or repository must be refused here (404).
 */
export class DrizzleCiAgentSource implements CiAgentSource {
  constructor(private readonly db: Db) {}

  async agent(workspaceId: string, agentId: string): Promise<CiAgent | undefined> {
    const [row] = await this.db
      .select({
        id: agents.id,
        name: agents.name,
        provider: agents.provider,
        model: agents.model,
        systemPrompt: agents.systemPrompt,
        strategy: agents.strategy,
        ciFailOn: agents.ciFailOn,
        version: agents.version,
      })
      .from(agents)
      .where(and(eq(agents.workspaceId, workspaceId), eq(agents.id, agentId)));
    return row;
  }

  async repo(workspaceId: string, repoId: string): Promise<CiRepo | undefined> {
    const [row] = await this.db
      .select({ id: repos.id, owner: repos.owner, name: repos.name, fullName: repos.fullName })
      .from(repos)
      .where(and(eq(repos.workspaceId, workspaceId), eq(repos.id, repoId)));
    return row;
  }

  /** Same filter as the review run snapshot: the link and the skill are both enabled (plan T6). */
  async enabledSkills(workspaceId: string, agentId: string): Promise<CiSkill[]> {
    return this.db
      .select({ name: skills.name, body: skills.body })
      .from(agentSkills)
      .innerJoin(skills, eq(skills.id, agentSkills.skillId))
      .where(
        and(
          eq(agentSkills.agentId, agentId),
          eq(skills.workspaceId, workspaceId),
          eq(agentSkills.enabled, true),
          eq(skills.enabled, true),
        ),
      )
      .orderBy(asc(agentSkills.order), asc(skills.id));
  }
}
