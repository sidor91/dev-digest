import type { Db } from '../../../db/client.js';
import { loadPullRevision } from '../../reviews/repository/pull.repo.js';
import type { BlastPorts } from '../application/get-blast-radius.js';

/**
 * Reads the pull through the shared revision read, which returns the stored
 * changed files only while the stored diff matches the PR head.
 */
export function blastPullStore(db: Db): BlastPorts['loadPull'] {
  return async (workspaceId, prId) => {
    const revision = await loadPullRevision(db, workspaceId, prId);
    if (!revision) return undefined;
    return {
      repoId: revision.pull.repoId,
      headSha: revision.pull.headSha,
      changedFiles: revision.files.map((file) => file.path),
    };
  };
}
