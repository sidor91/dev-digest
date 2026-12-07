/**
 * The conventions use case with stub ports. Expected values come from plan
 * section 4.4 and criterion C9.
 */
import { describe, expect, it, vi } from 'vitest';
import { readConventions } from '../../src/application/conventions.js';
import { Failure } from '../../src/application/failures.js';
import type {
  ConventionDirectory,
  ConventionRecord,
  RepositoryDirectory,
} from '../../src/application/ports.js';

const { signal } = new AbortController();

const convention = (rule: string, status: ConventionRecord['status']): ConventionRecord => ({
  rule,
  status,
  evidencePath: null,
  evidenceStartLine: null,
  evidenceEndLine: null,
});
// The accepted rules are not in alphabetical order, so sorting them would show.
const ALL = [
  convention('Use early returns.', 'accepted'),
  convention('Await every promise.', 'pending'),
  convention('Use tabs.', 'rejected'),
  convention('Avoid global state.', 'accepted'),
];

function ports(all: readonly ConventionRecord[] = ALL) {
  return {
    repositories: {
      listRepos: vi.fn<RepositoryDirectory['listRepos']>(async () => [
        { id: 'repo-pay', owner: 'Acme', name: 'Payments-API' },
      ]),
    },
    conventions: { listConventions: vi.fn<ConventionDirectory['listConventions']>(async () => all) },
  };
}

describe('readConventions', () => {
  it('gives the accepted rules in API order, counts the pending ones and uses the API spelling', async () => {
    const given = ports();
    await expect(readConventions(given, 'acme/payments-api', signal)).resolves.toEqual({
      repo: 'Acme/Payments-API',
      accepted: [ALL[0], ALL[3]],
      pending: 1,
    });
    expect(given.conventions.listConventions.mock.calls).toHaveLength(1);
    expect(given.conventions.listConventions).toHaveBeenCalledWith('repo-pay', signal);
    expect(given.repositories.listRepos.mock.calls).toHaveLength(1);
    expect(given.repositories.listRepos).toHaveBeenCalledWith(signal);
  });

  it('gives an empty result for a repository without conventions', async () => {
    await expect(readConventions(ports([]), 'acme/payments-api', signal)).resolves.toEqual({
      repo: 'Acme/Payments-API',
      accepted: [],
      pending: 0,
    });
  });

  it('does not read conventions when the repository is not found', async () => {
    const given = ports();
    await expect(readConventions(given, 'acme/web', signal)).rejects.toMatchObject({ kind: 'repo_not_found' });
    expect(given.conventions.listConventions).not.toHaveBeenCalled();
  });

  it('passes on the failure of the conventions port', async () => {
    const broken = new Failure('server_error');
    const given = ports();
    given.conventions.listConventions.mockRejectedValueOnce(broken);
    await expect(readConventions(given, 'acme/payments-api', signal)).rejects.toBe(broken);
  });
});
