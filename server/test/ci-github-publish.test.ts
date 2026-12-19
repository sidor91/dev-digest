import type { GitHubClient } from '@devdigest/shared/adapters';
import { describe, expect, it } from 'vitest';
import { MockGitHubClient, MOCK_WORKFLOW_SCOPE_ERROR } from '../src/adapters/mocks.js';
import { CiPublishError } from '../src/modules/ci/application/ports.js';
import { createGitHubPullRequestPort } from '../src/modules/ci/infrastructure/github-publish.js';
import { ConfigError } from '../src/platform/errors.js';

/**
 * The install pull request port (AC-31, AC-34): only a GitHub refusal, an
 * error with a numeric HTTP `status` as Octokit's RequestError and the mock
 * carry, becomes `CiPublishError`. Anything else (a missing token, a
 * programming error) passes through, so the route does not report it as a 502
 * from GitHub.
 */

const REPO = { owner: 'acme', name: 'app' };
const COMMIT = { branch: 'devdigest/ci', base: 'main', message: 'm', files: [], replaceFolders: [] };
const PR = { title: 't', head: 'devdigest/ci', base: 'main', body: 'b' };

const calls = {
  defaultBranch: (port: ReturnType<typeof createGitHubPullRequestPort>) => port.defaultBranch(REPO),
  commit: (port: ReturnType<typeof createGitHubPullRequestPort>) => port.commit(REPO, COMMIT),
  findOpenPullRequest: (port: ReturnType<typeof createGitHubPullRequestPort>) =>
    port.findOpenPullRequest(REPO, 'devdigest/ci'),
  openPullRequest: (port: ReturnType<typeof createGitHubPullRequestPort>) => port.openPullRequest(REPO, PR),
};

describe('createGitHubPullRequestPort failures', () => {
  it.each(Object.entries(calls))('%s passes a ConfigError from the client factory through unchanged', async (_name, call) => {
    const config = new ConfigError('GITHUB_TOKEN is not configured');
    const port = createGitHubPullRequestPort(async () => {
      throw config;
    });

    await expect(call(port)).rejects.toBe(config);
  });

  it('passes a programming error from the client through unchanged', async () => {
    const bug = new TypeError("Cannot read properties of undefined (reading 'default_branch')");
    const client = {
      getRepository: async () => {
        throw bug;
      },
    } as unknown as GitHubClient;

    await expect(calls.defaultBranch(createGitHubPullRequestPort(async () => client))).rejects.toBe(bug);
  });

  it("turns an error with a numeric status into CiPublishError('github') with GitHub's message (AC-34)", async () => {
    const client = new MockGitHubClient({ openPullRequestError: { status: 422, message: 'Validation Failed' } });

    const failure = await calls.openPullRequest(createGitHubPullRequestPort(async () => client)).catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(CiPublishError);
    expect(failure).toMatchObject({ failure: 'github', githubMessage: 'Validation Failed' });
  });

  it("recognises GitHub's workflow scope refusal by its message, at 404 or 403 (AC-31)", async () => {
    for (const status of [404, 403]) {
      const client = new MockGitHubClient({ commitFilesError: { ...MOCK_WORKFLOW_SCOPE_ERROR, status } });

      const failure = await calls.commit(createGitHubPullRequestPort(async () => client)).catch((e: unknown) => e);

      expect(failure).toBeInstanceOf(CiPublishError);
      expect(failure).toMatchObject({ failure: 'workflow_scope' });
    }
  });
});
