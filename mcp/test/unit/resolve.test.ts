/**
 * Name and number resolution with stub ports. Expected values come from plan
 * sections 4 and 6 (E6-E8).
 */
import { describe, expect, it, vi } from 'vitest';
import { Failure } from '../../src/application/failures.js';
import type { PullList, PullRecord, RepoRecord, RepositoryDirectory } from '../../src/application/ports.js';
import { resolvePullId, resolveRepository } from '../../src/application/resolve.js';

const { signal } = new AbortController();
const REPOS: readonly RepoRecord[] = [
  { id: 'repo-web', owner: 'acme', name: 'web' },
  { id: 'repo-pay', owner: 'Acme', name: 'Payments-API' },
];
const PULLS: readonly PullRecord[] = [
  { id: 'pull-48', number: 48 },
  { id: 'pull-482', number: 482 },
  { id: 'pull-4820', number: 4820 },
];

const directory = (repos: readonly RepoRecord[] = REPOS) => ({
  listRepos: vi.fn<RepositoryDirectory['listRepos']>(async () => repos),
});
const pullList = (pulls: readonly PullRecord[] = PULLS) => ({
  listPulls: vi.fn<PullList['listPulls']>(async () => pulls),
});
const ports = (repos?: readonly RepoRecord[], pulls?: readonly PullRecord[]) => ({
  repositories: directory(repos),
  pulls: pullList(pulls),
  pullIds: new Map<string, string>(),
});

/** The failure of a rejected promise. */
async function failureOf(promise: Promise<unknown>): Promise<Failure> {
  const error = await promise.then(() => undefined, (rejected: unknown) => rejected);
  expect(error).toBeInstanceOf(Failure);
  return error as Failure;
}

describe('resolveRepository', () => {
  it('matches owner/name in any case and returns the spelling of the API', async () => {
    const repositories = directory();
    await expect(resolveRepository(repositories, 'acme/payments-api', signal)).resolves.toBe(REPOS[1]);
    expect(repositories.listRepos.mock.calls).toHaveLength(1);
    expect(repositories.listRepos).toHaveBeenCalledWith(signal);
  });

  it.each(['', 'acme', 'acme/', ' acme/web', 'acme/web/x'])('refuses %j without reading', async (repo) => {
    const repositories = directory();
    expect((await failureOf(resolveRepository(repositories, repo, signal))).kind).toBe('invalid_repo');
    expect(repositories.listRepos).not.toHaveBeenCalled();
  });

  it('reports the known names when none matches', async () => {
    const failure = await failureOf(resolveRepository(directory(), 'acme/payments', signal));
    expect(failure.kind).toBe('repo_not_found');
    expect(failure.details?.knownRepos).toEqual(['acme/web', 'Acme/Payments-API']);
  });

  it('refuses a name that two repositories match, even with an exact spelling', async () => {
    const twins = [...REPOS, { id: 'repo-twin', owner: 'acme', name: 'payments-api' }];
    const failure = await failureOf(resolveRepository(directory(twins), 'acme/payments-api', signal));
    expect(failure.kind).toBe('repo_ambiguous');
  });
});

describe('resolvePullId', () => {
  it('gives the id of the number in the matching repository', async () => {
    const given = ports();
    await expect(resolvePullId(given, 'acme/payments-api', 482, signal)).resolves.toBe('pull-482');
    expect(given.pulls.listPulls.mock.calls).toHaveLength(1);
    expect(given.pulls.listPulls).toHaveBeenCalledWith('repo-pay', signal);
  });

  it('refuses a number that is not listed', async () => {
    const failure = await failureOf(resolvePullId(ports(), 'acme/web', 4, signal));
    expect(failure.kind).toBe('pull_not_found');
  });

  it('does not read pull requests when the repository is not found', async () => {
    const given = ports([]);
    expect((await failureOf(resolvePullId(given, 'acme/web', 482, signal))).kind).toBe('repo_not_found');
    expect(given.pulls.listPulls).not.toHaveBeenCalled();
  });

  it('passes on the failure of a port', async () => {
    const broken = new Failure('server_error');
    const given = ports();
    given.pulls.listPulls.mockRejectedValueOnce(broken);
    await expect(resolvePullId(given, 'acme/web', 482, signal)).rejects.toBe(broken);
  });
});
