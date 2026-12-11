import { sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.js';

/**
 * Counts, per document path of one repository, the distinct agents of the
 * workspace that use it (AC-5): directly through `agents.context_attachments`,
 * or through an enabled link to an enabled skill whose
 * `skills.context_attachments` attaches it. An agent is counted once per path.
 */
export class UsedByStore {
  constructor(private readonly db: Db) {}

  async usedBy(workspaceId: string, repoId: string): Promise<Map<string, number>> {
    const rows = await this.db.execute<{ path: string; agents: number }>(sql`
      select path, count(distinct agent_id)::int as agents
      from (
        select a.id as agent_id, attachment->>'path' as path
        from agents a
        cross join lateral jsonb_array_elements(a.context_attachments) as attachment
        where a.workspace_id = ${workspaceId}
          and lower(attachment->>'repo_id') = lower(${repoId})
        union
        select a.id, attachment->>'path'
        from agents a
        join agent_skills l on l.agent_id = a.id and l.enabled
        join skills s on s.id = l.skill_id and s.enabled and s.workspace_id = a.workspace_id
        cross join lateral jsonb_array_elements(s.context_attachments) as attachment
        where a.workspace_id = ${workspaceId}
          and lower(attachment->>'repo_id') = lower(${repoId})
      ) as uses
      where path is not null
      group by path
    `);
    return new Map(rows.map((row) => [row.path, Number(row.agents)]));
  }
}
