import { and, asc, eq } from 'drizzle-orm';
import type { Db } from '../../../db/client.js';
import { parseContextAttachments } from '../../../db/rows.js';
import { agents, agentSkills, skills } from '../../../db/schema.js';
import type {
  AttachmentOwner,
  AttachmentStore,
  ReplaceOutcome,
  StoredAttachment,
} from '../application/attachments.js';

type Reader = Pick<Db, 'select'>;
type ContextAttachmentRow = (typeof agents.$inferSelect)['contextAttachments'][number];

/** Pairs of a stored `context_attachments` value; malformed entries are dropped. */
const fromRows = (rows: unknown): StoredAttachment[] =>
  parseContextAttachments(rows).map(({ repo_id, path }) => ({ repoId: repo_id.toLowerCase(), path }));

const toRows = (attachments: StoredAttachment[]): ContextAttachmentRow[] =>
  attachments.map(({ repoId, path }) => ({ repo_id: repoId, path }));

/** The owner's stored value, optionally locking its row; undefined when it is not in the workspace. */
async function storedValue(
  reader: Reader,
  workspaceId: string,
  owner: AttachmentOwner,
  lock: boolean,
): Promise<{ value: unknown } | undefined> {
  if (owner.kind === 'agent') {
    const query = reader
      .select({ value: agents.contextAttachments })
      .from(agents)
      .where(and(eq(agents.id, owner.id), eq(agents.workspaceId, workspaceId)));
    const [row] = lock ? await query.for('update') : await query;
    return row;
  }
  const query = reader
    .select({ value: skills.contextAttachments })
    .from(skills)
    .where(and(eq(skills.id, owner.id), eq(skills.workspaceId, workspaceId)));
  const [row] = lock ? await query.for('update') : await query;
  return row;
}

/**
 * Attachment persistence. Writes only `agents.context_attachments` or
 * `skills.context_attachments`: no version bump and no version snapshot (AC-15).
 */
export function createAttachmentStore(db: Db): AttachmentStore {
  return {
    async attachments(workspaceId, owner) {
      const row = await storedValue(db, workspaceId, owner, false);
      return row && fromRows(row.value);
    },

    async inherited(workspaceId, agentId) {
      const rows = await db
        .select({ skillId: skills.id, skillName: skills.name, value: skills.contextAttachments })
        .from(agentSkills)
        .innerJoin(agents, and(eq(agents.id, agentSkills.agentId), eq(agents.workspaceId, workspaceId)))
        .innerJoin(skills, and(
          eq(skills.id, agentSkills.skillId),
          eq(skills.workspaceId, workspaceId),
          eq(skills.enabled, true),
        ))
        .where(and(eq(agentSkills.agentId, agentId), eq(agentSkills.enabled, true)))
        // Same order as the agent's skill list and the launch snapshot.
        .orderBy(asc(agentSkills.order), asc(skills.id));
      return rows.flatMap(({ skillId, skillName, value }) =>
        fromRows(value).map((attachment) => ({ ...attachment, skillId, skillName })),
      );
    },

    async replace(workspaceId, owner, decide) {
      return db.transaction(async (tx): Promise<ReplaceOutcome> => {
        // The row lock serializes concurrent saves of the same owner, so the
        // decision is made against the list that the write replaces.
        const row = await storedValue(tx, workspaceId, owner, true);
        if (!row) return { kind: 'not_found' };
        const decision = decide(fromRows(row.value));
        if (decision.kind !== 'write') return decision;
        const contextAttachments = toRows(decision.attachments);
        if (owner.kind === 'agent') {
          await tx.update(agents).set({ contextAttachments }).where(eq(agents.id, owner.id));
        } else {
          await tx.update(skills).set({ contextAttachments }).where(eq(skills.id, owner.id));
        }
        return { kind: 'saved', attachments: decision.attachments };
      });
    },
  };
}
