import { changedLineRanges } from '../domain/changed-ranges.js';
import type { BriefFileRole } from '../domain/facts.js';
import type { BriefFactReader } from '../application/ports.js';

/**
 * Where the pull request's revision and the file roles come from (wired in
 * `composition.ts`): the reviews module's `loadPullRevision` bound to the
 * database, and its Smart Diff `classifyFile`. Declared structurally so this
 * adapter does not depend on that module.
 */
export interface PullFactSources {
  loadRevision(
    workspaceId: string,
    prId: string,
  ): Promise<
    | {
        pull: { title: string; body: string | null; linkedIssueNumber: number | null };
        files: { path: string; additions: number; deletions: number; patch: string | null }[];
        matchingDiff: boolean;
      }
    | undefined
  >;
  classifyFile(path: string): BriefFileRole;
}

/**
 * The pull request's own facts from its stored revision, read through the
 * reviews module's shared revision read: title, body, linked issue, and the
 * changed files with their Smart Diff role and changed line ranges (plan D3,
 * D4, D8). The stored patch is reduced to hunk header numbers here, so no
 * patch text leaves this reader (AC-24). A stored diff of another head gives
 * no changed files and `matchingDiff: false`.
 */
export function createPullFactReader(sources: PullFactSources): BriefFactReader['pull'] {
  return async ({ workspaceId, pull }) => {
    const revision = await sources.loadRevision(workspaceId, pull.id);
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
        role: sources.classifyFile(file.path),
        ranges: changedLineRanges(file.patch),
      })),
    };
  };
}
