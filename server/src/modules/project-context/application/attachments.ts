/**
 * Project context attachments of agents and skills (spec AC-14–AC-17, plan D8).
 * An attachment names a repository document by `(repoId, path)` only; the text
 * is read at run time. Attachments change through these use cases alone, never
 * through the agent or skill editors, so a change bumps no version (AC-15).
 */

export interface StoredAttachment {
  /** Repository ID in canonical lower-case form. */
  repoId: string;
  path: string;
}

/** A document an agent receives through an enabled link to an enabled skill. */
export interface InheritedAttachment extends StoredAttachment {
  skillId: string;
  skillName: string;
}

export interface AttachmentOwner {
  kind: 'agent' | 'skill';
  id: string;
}

/**
 * `conflict`: under the lock a pair turned out to be new although it was
 * stored at the earlier read, so its repository was not listed. The caller
 * can retry the save.
 */
export type ReplaceDecision =
  | { kind: 'write'; attachments: StoredAttachment[] }
  | { kind: 'rejected'; problems: AttachmentProblem[] }
  | { kind: 'conflict' };

export type ReplaceOutcome =
  | { kind: 'not_found' }
  | { kind: 'rejected'; problems: AttachmentProblem[] }
  | { kind: 'conflict' }
  | { kind: 'saved'; attachments: StoredAttachment[] };

export interface AttachmentStore {
  /** The owner's stored attachments in order; undefined when the owner is not in the workspace. */
  attachments(workspaceId: string, owner: AttachmentOwner): Promise<StoredAttachment[] | undefined>;
  /**
   * Attachments the agent receives through enabled links to enabled skills of
   * the workspace, in link order, each skill's list in its stored order.
   */
  inherited(workspaceId: string, agentId: string): Promise<InheritedAttachment[]>;
  /**
   * Atomically replace the owner's attachments: lock the owner row, pass its
   * stored list to `decide`, and write only `context_attachments` when the
   * decision is to write. Nothing else of the row changes. `decide` is
   * synchronous, so no I/O happens while the row lock is held.
   */
  replace(
    workspaceId: string,
    owner: AttachmentOwner,
    decide: (stored: StoredAttachment[]) => ReplaceDecision,
  ): Promise<ReplaceOutcome>;
}

export type AttachmentProblemReason = 'duplicate' | 'unknown_repo' | 'unknown_path';

export interface AttachmentProblem {
  /** Position in the submitted list. */
  index: number;
  repoId: string;
  path: string;
  reason: AttachmentProblemReason;
}

export interface AttachmentPorts {
  store: AttachmentStore;
  /**
   * Document paths of a fresh discovery listing of the workspace's repository
   * (D8): empty when it has no local copy, undefined when the repository is not
   * in the workspace.
   */
  listPaths(workspaceId: string, repoId: string): Promise<ReadonlySet<string> | undefined>;
}

export type AgentAttachmentsResult =
  | { kind: 'not_found' }
  | { kind: 'ok'; attachments: StoredAttachment[]; inherited: InheritedAttachment[] };

export type SkillAttachmentsResult = { kind: 'not_found' } | { kind: 'ok'; attachments: StoredAttachment[] };

export type AgentReplaceResult =
  | { kind: 'not_found' }
  | { kind: 'rejected'; problems: AttachmentProblem[] }
  | { kind: 'conflict' }
  | { kind: 'ok'; attachments: StoredAttachment[]; inherited: InheritedAttachment[] };

export type SkillReplaceResult =
  | { kind: 'not_found' }
  | { kind: 'rejected'; problems: AttachmentProblem[] }
  | { kind: 'conflict' }
  | { kind: 'ok'; attachments: StoredAttachment[] };

const canonical = ({ repoId, path }: StoredAttachment): StoredAttachment => ({ repoId: repoId.toLowerCase(), path });
const keyOf = ({ repoId, path }: StoredAttachment) => `${repoId}\0${path}`;

export class ContextAttachmentService {
  constructor(private readonly ports: AttachmentPorts) {}

  async agent(workspaceId: string, agentId: string): Promise<AgentAttachmentsResult> {
    const attachments = await this.ports.store.attachments(workspaceId, { kind: 'agent', id: agentId });
    if (!attachments) return { kind: 'not_found' };
    return { kind: 'ok', attachments, inherited: await this.ports.store.inherited(workspaceId, agentId) };
  }

  async skill(workspaceId: string, skillId: string): Promise<SkillAttachmentsResult> {
    const attachments = await this.ports.store.attachments(workspaceId, { kind: 'skill', id: skillId });
    return attachments ? { kind: 'ok', attachments } : { kind: 'not_found' };
  }

  async replaceAgent(workspaceId: string, agentId: string, submitted: StoredAttachment[]): Promise<AgentReplaceResult> {
    const outcome = await this.replace(workspaceId, { kind: 'agent', id: agentId }, submitted);
    if (outcome.kind !== 'saved') return outcome;
    return {
      kind: 'ok',
      attachments: outcome.attachments,
      inherited: await this.ports.store.inherited(workspaceId, agentId),
    };
  }

  async replaceSkill(workspaceId: string, skillId: string, submitted: StoredAttachment[]): Promise<SkillReplaceResult> {
    const outcome = await this.replace(workspaceId, { kind: 'skill', id: skillId }, submitted);
    return outcome.kind === 'saved' ? { kind: 'ok', attachments: outcome.attachments } : outcome;
  }

  private async replace(
    workspaceId: string,
    owner: AttachmentOwner,
    submitted: StoredAttachment[],
  ): Promise<ReplaceOutcome> {
    const current = await this.ports.store.attachments(workspaceId, owner);
    if (!current) return { kind: 'not_found' };
    const attachments = submitted.map(canonical);
    // List the repositories of the new pairs before the row is locked, so the
    // lock never waits on Git or on another database connection. Repositories
    // whose pairs are all stored are not listed: a broken local copy then
    // blocks only saves that attach a new document from it.
    const storedKeys = new Set(current.map(keyOf));
    const listings = new Map<string, ReadonlySet<string> | undefined>();
    for (const attachment of attachments) {
      const { repoId } = attachment;
      if (storedKeys.has(keyOf(attachment)) || listings.has(repoId)) continue;
      listings.set(repoId, await this.ports.listPaths(workspaceId, repoId));
    }
    return this.ports.store.replace(workspaceId, owner, (stored) => {
      const locked = new Set(stored.map(keyOf));
      const unlisted = attachments.some((attachment) =>
        !locked.has(keyOf(attachment)) && !listings.has(attachment.repoId));
      if (unlisted) return { kind: 'conflict' };
      const problems = findProblems(attachments, stored, listings);
      return problems.length > 0 ? { kind: 'rejected', problems } : { kind: 'write', attachments };
    });
  }
}

/**
 * Problems of a submitted list (D8): a pair submitted twice is a duplicate;
 * a pair already stored is accepted unchanged, even when its document has
 * left the repository; every new pair must name a repository of the
 * workspace and a path of that repository's fresh discovery listing.
 */
function findProblems(
  attachments: StoredAttachment[],
  stored: StoredAttachment[],
  listings: ReadonlyMap<string, ReadonlySet<string> | undefined>,
): AttachmentProblem[] {
  const storedKeys = new Set(stored.map(keyOf));
  const seen = new Set<string>();
  const problems: AttachmentProblem[] = [];
  attachments.forEach((attachment, index) => {
    const key = keyOf(attachment);
    const reason = seen.has(key) ? 'duplicate' : storedKeys.has(key) ? undefined : newPairProblem(attachment, listings);
    if (reason) problems.push({ index, ...attachment, reason });
    seen.add(key);
  });
  return problems;
}

function newPairProblem(
  { repoId, path }: StoredAttachment,
  listings: ReadonlyMap<string, ReadonlySet<string> | undefined>,
): AttachmentProblemReason | undefined {
  const paths = listings.get(repoId);
  if (!paths) return 'unknown_repo';
  return paths.has(path) ? undefined : 'unknown_path';
}
