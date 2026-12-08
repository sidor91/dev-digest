import type { Db } from '../../../db/client.js';
import { loadPullRevision } from '../../reviews/repository/pull.repo.js';
import { classifyFile } from '../../reviews/domain/smart-diff/index.js';
import { changedLineRanges } from '../domain/changed-ranges.js';
import type { BriefFactReader } from '../application/ports.js';

/**
 * The pull request's own facts from its stored revision, read through the
 * reviews module's shared revision read: title, body, linked issue, and the
 * changed files with their Smart Diff role and changed line ranges (plan D3,
 * D4, D8). The stored patch is reduced to hunk header numbers here, so no
 * patch text leaves this reader (AC-24). A stored diff of another head gives
 * no changed files and `matchingDiff: false`.
 */
export function createPullFactReader(db: Db): BriefFactReader['pull'] {
  return async ({ workspaceId, pull }) => {
    const revision = await loadPullRevision(db, workspaceId, pull.id);
    if (!revision) return undefined;
    return {
      title: revision.pull.title,
      body: revision.pull.body,
      linkedIssueNumber: revision.pull.linkedIssueNumber,
      matchingDiff: revision.matchingDiff,
      changedFiles: revision.files.map((file) => ({
        path: file.path,
        additions: file.additions,
        deletions: file.deletions,
        role: classifyFile(file.path),
        ranges: changedLineRanges(file.patch),
      })),
    };
  };
}
