import { describe, expect, it, vi } from 'vitest';
import type { RepoRef } from '@devdigest/shared/adapters';
import { MockGitClient, MockGitHubClient } from '../src/adapters/mocks.js';
import { createIntentSourceReader } from '../src/modules/reviews/infrastructure/intent-sources.js';
import { findIntentSources } from '../src/modules/reviews/application/intent-references.js';

const pull = {
  repo: { owner: 'example', name: 'repo' }, number: 10, base: 'main', branch: 'fix/retry',
  headSha: 'a'.repeat(40), baseSha: 'b'.repeat(40), linkedIssue: null,
  title: 'Retry failed writes', body: 'Requirements are in docs/spec.md. See also [guide](https://example.com/guide).',
};

describe('Intent source resolution', () => {
  it('finds a delegated repository path and cites the immutable base blob when the PR head lacks the file', async () => {
    const [document, guide] = findIntentSources(pull);
    expect(document).toMatchObject({ kind: 'repo_file', required: true });
    expect(guide).toMatchObject({ kind: 'public_page', required: false });
    const git = new MockGitClient();
    const readFiles = vi.spyOn(git, 'readFilesAt').mockImplementation(async (_repo, sha) =>
      sha === pull.baseSha ? new Map([['docs/spec.md', 'Retry once on timeout.']]) : new Map());
    const github = new MockGitHubClient();
    const reader = createIntentSourceReader(pull, git, async () => github, github);
    expect(await reader.read(document!)).toMatchObject({
      status: 'read', text: 'Retry once on timeout.',
      url: `https://github.com/example/repo/blob/${pull.baseSha}/docs/spec.md`,
    });
    expect(readFiles.mock.calls.map(([, sha]) => sha)).toEqual([pull.headSha, pull.baseSha]);
  });

  it('uses the GitHub issue adapter for explicit links and an unauthenticated client across repositories', async () => {
    const [outside, inside] = findIntentSources({
      ...pull, body: 'See other/project#12 and closes #41.',
    });
    const github = new MockGitHubClient();
    const publicGitHub = new MockGitHubClient();
    const privateIssue = vi.spyOn(github, 'getIssue');
    const publicIssue = vi.spyOn(publicGitHub, 'getIssue');
    const reader = createIntentSourceReader(pull, new MockGitClient(), async () => github, publicGitHub);
    expect((await reader.read(outside!)).status).toBe('read');
    expect((await reader.read(inside!)).status).toBe('read');
    expect(publicIssue).toHaveBeenCalledWith({ owner: 'other', name: 'project' }, 12, expect.any(AbortSignal));
    expect(privateIssue).toHaveBeenCalledWith(pull.repo, 41, expect.any(AbortSignal));
  });

  it('checks the pinned head on GitHub before falling back to a locally available base', async () => {
    const [document] = findIntentSources(pull);
    const git = new MockGitClient();
    const local = vi.spyOn(git, 'readFilesAt').mockImplementation(async (_repo, sha) =>
      sha === pull.baseSha ? new Map([['docs/spec.md', 'Previous requirements.']]) : new Map());
    const github = Object.assign(new MockGitHubClient(), {
      getFileAt: vi.fn(async () => ({ sha: pull.headSha, text: 'Updated requirements.' })),
    });
    const reader = createIntentSourceReader(pull, git, async () => github, github);
    expect(await reader.read(document!)).toMatchObject({
      status: 'read', text: 'Updated requirements.',
      url: `https://github.com/example/repo/blob/${pull.headSha}/docs/spec.md`,
    });
    expect(local).toHaveBeenCalledTimes(1);
  });

  it('pins repository links on the PR own branches and resolves other slash-delimited refs', async () => {
    const [head, base, release] = findIntentSources({
      ...pull, body: '[Head plan](https://github.com/example/repo/blob/fix/retry/docs/head.md) ' +
        '[Base spec](https://github.com/example/repo/blob/main/docs/base.md) ' +
        '[Release plan](https://github.com/example/repo/blob/specs/release/docs/plan.md)',
    });
    const sha = 'e'.repeat(40);
    const github = Object.assign(new MockGitHubClient(), {
      getFileAt: vi.fn(async (_repo: RepoRef, ref: string, path: string) => ref === 'specs'
        ? undefined : { sha: ref === 'specs/release' ? sha : ref, text: path }),
    });
    const reader = createIntentSourceReader(pull, new MockGitClient(), async () => github, github);
    expect(await reader.read(head!)).toMatchObject({ url: `https://github.com/example/repo/blob/${pull.headSha}/docs/head.md` });
    expect(await reader.read(base!)).toMatchObject({ url: `https://github.com/example/repo/blob/${pull.baseSha}/docs/base.md` });
    expect(await reader.read(release!)).toMatchObject({ url: `https://github.com/example/repo/blob/${sha}/docs/plan.md` });
  });

  it('pins an explicit base-repo branch to base when the fork head has the same branch name', async () => {
    const context = { ...pull, branch: 'main', body: '[Base spec](https://github.com/example/repo/blob/main/docs/policy.md) and docs/spec.md' };
    const [explicit, relative] = findIntentSources(context);
    const github = Object.assign(new MockGitHubClient(), {
      getFileAt: async (_repo: RepoRef, ref: string) => ({ sha: ref, text: 'Requirements' }),
    });
    const reader = createIntentSourceReader(context, new MockGitClient(), async () => github, github);
    expect(await reader.read(explicit!)).toMatchObject({ url: `https://github.com/example/repo/blob/${pull.baseSha}/docs/policy.md` });
    expect(await reader.read(relative!)).toMatchObject({ url: `https://github.com/example/repo/blob/${pull.headSha}/docs/spec.md` });
  });

  it('finds linked issues for a PR without a description', async () => {
    const github = Object.assign(new MockGitHubClient(), {
      listLinkedIssues: async () => [{ repo: pull.repo, number: 23 }],
    });
    const reader = createIntentSourceReader({ ...pull, body: '' }, new MockGitClient(), async () => github, new MockGitHubClient());
    expect(await reader.discover()).toMatchObject([{ kind: 'github_issue', url: 'https://github.com/example/repo/issues/23' }]);
  });

  it.each(['git', 'github'] as const)('reports an oversized %s document as limited', async (adapter) => {
    const [document] = findIntentSources(pull);
    const git = new MockGitClient({ files: adapter === 'git' ? { 'docs/spec.md': 'x'.repeat(128 * 1024 + 1) } : {} });
    const github = Object.assign(new MockGitHubClient(), {
      getFileAt: vi.fn(async () => adapter === 'github' ? { status: 'limit' as const } : undefined),
    });
    const reader = createIntentSourceReader(pull, git, async () => github, github);
    expect(await reader.read(document!)).toEqual({ status: 'limit', reason: 'Source exceeded the size limit' });
  });
});
