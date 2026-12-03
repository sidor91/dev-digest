import { Failure } from './failures.js';
import type { RepoRecord, RepositoryDirectory } from './ports.js';

/** The shape of owner/name. */
export const REPO_NAME = /^[\w.-]+\/[\w.-]+$/;

/**
 * The only repository that DevDigest knows as `repo`, written as owner/name in
 * any case. The returned record carries the spelling of the API. The value is
 * taken as it is: it is neither trimmed nor read as a URL.
 */
export async function resolveRepository(
  repositories: RepositoryDirectory,
  repo: string,
  signal: AbortSignal,
): Promise<RepoRecord> {
  if (!REPO_NAME.test(repo)) throw new Failure('invalid_repo');
  const wanted = repo.toLowerCase();
  const repos = await repositories.listRepos(signal);
  const [found, ...others] = repos.filter((record) => fullName(record).toLowerCase() === wanted);
  if (!found) throw new Failure('repo_not_found', { knownRepos: repos.map(fullName) });
  // An exact spelling does not decide: the caller cannot know which one is meant.
  if (others.length > 0) throw new Failure('repo_ambiguous');
  return found;
}

const fullName = ({ owner, name }: RepoRecord): string => `${owner}/${name}`;
