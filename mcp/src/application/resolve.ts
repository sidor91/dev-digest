import { Failure } from './failures.js';
import type { PullIdCache, PullList, RepoRecord, RepositoryDirectory } from './ports.js';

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

interface PullPorts {
  readonly repositories: RepositoryDirectory;
  readonly pulls: PullList;
}

/** The id of pull request number `pr` of `repo`, read from DevDigest. */
export async function resolvePullId(
  ports: PullPorts,
  repo: string,
  pr: number,
  signal: AbortSignal,
): Promise<string> {
  const { id } = await resolveRepository(ports.repositories, repo, signal);
  const pull = (await ports.pulls.listPulls(id, signal)).find((record) => record.number === pr);
  if (!pull) throw new Failure('pull_not_found');
  return pull.id;
}

/**
 * Gives `use` the id of the pull request, from the cache when it is there, so
 * that the slow pull request list is read once per process. When `use` finds
 * that DevDigest no longer has a cached id, the id is resolved and used once more.
 *
 * `use` runs a second time after such a retry, so it must only read. A write
 * inside it could be sent twice.
 */
export async function withPullId<T>(
  ports: PullPorts & { readonly pullIds: PullIdCache },
  repo: string,
  pr: number,
  signal: AbortSignal,
  use: (pullId: string) => Promise<T>,
): Promise<T> {
  // "#" cannot be part of a repository name, so no two pairs share a key.
  const key = `${repo.toLowerCase()}#${pr}`;
  const cached = ports.pullIds.get(key);
  if (cached !== undefined) {
    try {
      return await use(cached);
    } catch (error) {
      if (!(error instanceof Failure && error.kind === 'pull_not_found')) throw error;
      ports.pullIds.delete(key);
    }
  }
  const pullId = await resolvePullId(ports, repo, pr, signal);
  ports.pullIds.set(key, pullId);
  return use(pullId);
}

const fullName = ({ owner, name }: RepoRecord): string => `${owner}/${name}`;
