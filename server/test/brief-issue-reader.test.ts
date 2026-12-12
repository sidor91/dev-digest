import { describe, expect, it } from 'vitest';
import type { IssueMeta } from '@devdigest/shared';
import type { GitHubClient, RepoRef } from '@devdigest/shared/adapters';
import type { BriefFactScope } from '../src/modules/brief/application/ports.js';
import { LINKED_ISSUE_READ_TIMEOUT_MS } from '../src/modules/brief/domain/limits.js';
import { createLinkedIssueReader } from '../src/modules/brief/infrastructure/issue-reader.js';

/**
 * T5 linked issue reader (AC-28 sources; plan D8): the issue is read from
 * GitHub for the pull request's repository with a 5 s deadline; no token, an
 * error, or the deadline gives null, which the brief names `unavailable`.
 */

const SCOPE: BriefFactScope = {
  workspaceId: 'ws-1',
  pull: { id: 'pr-1', repoId: 'repo-1', owner: 'acme', name: 'payments-api', number: 482, headSha: 'a'.repeat(40) },
};

type GetIssue = GitHubClient['getIssue'];
const github = (getIssue: GetIssue) => async () => ({ getIssue });

describe('linked issue reader', () => {
  it('reads the issue of the pull request repository with an abort signal', async () => {
    const calls: { repo: RepoRef; n: number; signal: AbortSignal | undefined }[] = [];
    const read = createLinkedIssueReader(
      github(async (repo, n, signal): Promise<IssueMeta> => {
        calls.push({ repo, n, signal });
        return { number: n, title: 'Payments fail on retry', body: 'Steps to reproduce.', state: 'open' };
      }),
    );

    expect(await read(SCOPE, 41)).toEqual({ number: 41, title: 'Payments fail on retry', body: 'Steps to reproduce.' });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ repo: { owner: 'acme', name: 'payments-api' }, n: 41 });
    expect(calls[0]!.signal).toBeInstanceOf(AbortSignal);
  });

  it('reads an issue without a body as an empty body', async () => {
    const read = createLinkedIssueReader(github(async (_repo, n) => ({ number: n, title: 'No body', body: null, state: 'open' })));

    expect(await read(SCOPE, 7)).toEqual({ number: 7, title: 'No body', body: '' });
  });

  it('gives null without a GitHub token', async () => {
    const read = createLinkedIssueReader(async () => {
      throw Object.assign(new Error('GITHUB_TOKEN is not configured'), { code: 'config_error' });
    });

    expect(await read(SCOPE, 41)).toBeNull();
  });

  it('gives null when GitHub fails', async () => {
    const read = createLinkedIssueReader(
      github(async () => {
        throw new Error('Not Found');
      }),
    );

    expect(await read(SCOPE, 41)).toBeNull();
  });

  it('gives null at the deadline and aborts the request', async () => {
    let signal: AbortSignal | undefined;
    const read = createLinkedIssueReader(
      // Never settles on its own, as a client that ignores the signal.
      github((_repo, _n, s) => {
        signal = s;
        return new Promise<IssueMeta>(() => {});
      }),
      { timeoutMs: 20 },
    );

    const started = Date.now();
    expect(await read(SCOPE, 41)).toBeNull();
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(signal?.aborted).toBe(true);
  });

  it('waits 5 seconds by default', () => {
    expect(LINKED_ISSUE_READ_TIMEOUT_MS).toBe(5_000);
  });
});
