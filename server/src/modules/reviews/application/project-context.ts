import type { RepoRef } from '@devdigest/shared/adapters';
import type { ProjectDocumentRead } from '../domain/project-context.js';

export interface ReadProjectDocumentsInput {
  /** The PR's repository; documents of other repositories are never read. */
  repo: RepoRef;
  pullNumber: number;
  /** The PR head commit as last imported; null or a short value means unknown. */
  headSha: string | null;
  /** Attached paths in the combined order. */
  paths: string[];
}

/**
 * Read attached documents for one run. The result has one entry per requested
 * path. Implementations never throw: a failure to resolve or read a commit
 * reports every path as `missing`.
 */
export type ReadProjectDocuments = (
  input: ReadProjectDocumentsInput,
) => Promise<Map<string, ProjectDocumentRead>>;
