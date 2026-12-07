import type { BlastRadiusReader, BlastRadiusRecord, PullIdCache, PullList, RepositoryDirectory } from './ports.js';
import { withPullId } from './resolve.js';

export interface BlastRadiusPorts {
  readonly repositories: RepositoryDirectory;
  readonly pulls: PullList;
  readonly pullIds: PullIdCache;
  readonly blast: BlastRadiusReader;
}

/**
 * The blast radius map that DevDigest has for pull request `pr` of `repo`. It
 * only reads, so `withPullId` may run the read again for a stale cached id.
 */
export async function readBlastRadius(
  ports: BlastRadiusPorts,
  repo: string,
  pr: number,
  signal: AbortSignal,
): Promise<BlastRadiusRecord> {
  return withPullId(ports, repo, pr, signal, (pullId) => ports.blast.getBlastRadius(pullId, signal));
}
