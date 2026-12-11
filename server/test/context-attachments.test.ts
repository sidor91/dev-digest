import { describe, expect, it } from 'vitest';
import {
  ContextAttachmentService,
  type AttachmentStore,
  type StoredAttachment,
} from '../src/modules/project-context/application/attachments.js';

const REPO = '6f1b2c3d-0000-4000-8000-000000000001';
const kept: StoredAttachment = { repoId: REPO, path: 'docs/kept.md' };

/**
 * A store whose locked row differs from the earlier unlocked read, as when
 * another save of the same skill commits between the two.
 */
function racingStore(unlocked: StoredAttachment[], locked: StoredAttachment[]) {
  const writes: StoredAttachment[][] = [];
  const store: AttachmentStore = {
    attachments: async () => unlocked,
    inherited: async () => [],
    replace: async (_workspaceId, _owner, decide) => {
      const decision = decide(locked);
      if (decision.kind !== 'write') return decision;
      writes.push(decision.attachments);
      return { kind: 'saved', attachments: decision.attachments };
    },
  };
  return { store, writes };
}

describe('ContextAttachmentService save under a concurrent change', () => {
  it('rejects the save as a retryable conflict when a pair became new under the lock and its repository was not listed', async () => {
    const { store, writes } = racingStore([kept], []);
    const listed: string[] = [];
    const service = new ContextAttachmentService({
      store,
      listPaths: async (_workspaceId, repoId) => {
        listed.push(repoId);
        return new Set([kept.path]);
      },
    });

    const result = await service.replaceSkill('workspace', 'skill', [kept]);

    expect(result).toEqual({ kind: 'conflict' });
    // The pair was stored at the unlocked read, so its repository was not listed.
    expect(listed).toEqual([]);
    expect(writes).toEqual([]);
  });
});
