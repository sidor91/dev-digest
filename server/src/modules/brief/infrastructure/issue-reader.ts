import type { GitHubClient } from '@devdigest/shared/adapters';
import { LINKED_ISSUE_READ_TIMEOUT_MS } from '../domain/limits.js';
import type { BriefFactReader, BriefLinkedIssue } from '../application/ports.js';

export interface LinkedIssueReaderOptions {
  /** Deadline of the whole read, the client lookup included. */
  timeoutMs?: number;
}

/**
 * Reads the pull request's linked issue from GitHub (plan D8). The client is
 * resolved per read, so a missing token (`ConfigError`) fails only this read.
 * Any failure, or no answer within the deadline, gives null, which the brief
 * names `unavailable`; the request is aborted at the deadline, and a client
 * that ignores the signal is no longer waited for.
 */
export function createLinkedIssueReader(
  github: () => Promise<Pick<GitHubClient, 'getIssue'>>,
  { timeoutMs = LINKED_ISSUE_READ_TIMEOUT_MS }: LinkedIssueReaderOptions = {},
): BriefFactReader['linkedIssue'] {
  return async ({ pull }, issueNumber) => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(null);
      }, timeoutMs);
      timer.unref?.();
    });
    const read = (async (): Promise<BriefLinkedIssue | null> => {
      const client = await github();
      const issue = await client.getIssue({ owner: pull.owner, name: pull.name }, issueNumber, controller.signal);
      return { number: issue.number, title: issue.title, body: issue.body ?? '' };
    })().catch(() => null);
    try {
      return await Promise.race([read, deadline]);
    } finally {
      clearTimeout(timer);
    }
  };
}
