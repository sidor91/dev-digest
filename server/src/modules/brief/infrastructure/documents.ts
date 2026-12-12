import type { BriefDocumentRead, BriefFactScope } from '../application/ports.js';

/**
 * Where the attached documents come from (wired in `composition.ts`): the
 * project context module's per-path agent count, and the reviews module's
 * project document reader, which reads at the pull request head as review
 * runs do. Declared structurally so this adapter does not depend on either
 * module's types.
 */
export interface BriefDocumentSources {
  /**
   * Paths of the repository's documents used by an agent of the workspace,
   * directly or through an enabled link to an enabled skill (`UsedByStore.usedBy`).
   */
  usedBy(workspaceId: string, repoId: string): Promise<ReadonlyMap<string, number>>;
  /** One entry per requested path; a path not read has a status other than `read` (`createProjectContextReader`). */
  read(input: {
    repo: { owner: string; name: string };
    pullNumber: number;
    headSha: string | null;
    paths: string[];
  }): Promise<ReadonlyMap<string, { status: string; text?: string }>>;
}

/**
 * Every document attached for the pull request's repository, each path once
 * and in path order, with its text at the head, or null when it was not read
 * (no local copy, missing, or unreadable), which the brief names `unavailable`
 * (AC-25; plan D8). With no attached document, no Git work runs.
 */
export async function readBriefDocuments(
  sources: BriefDocumentSources,
  { workspaceId, pull }: BriefFactScope,
): Promise<BriefDocumentRead[]> {
  const used = await sources.usedBy(workspaceId, pull.repoId);
  const paths = [...used.keys()].sort(compare);
  if (paths.length === 0) return [];
  const reads = await sources.read({
    repo: { owner: pull.owner, name: pull.name },
    pullNumber: pull.number,
    headSha: pull.headSha,
    paths,
  });
  return paths.map((path) => {
    const read = reads.get(path);
    return { path, text: read?.status === 'read' && typeof read.text === 'string' ? read.text : null };
  });
}

/** Code unit order, the order of the document blocks in the prompt. */
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
