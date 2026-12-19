import type { GitHubClient } from '@devdigest/shared/adapters';
import { CiPublishError, type CiPullRequestPort, type CiRepoRef } from '../application/ports.js';

/**
 * GitHub's refusal to write under `.github/workflows/` without the `workflow`
 * scope (AC-31). GitHub has answered it with 404 or 403 and the text
 * "refusing to allow a Personal Access Token to create or update workflow …
 * without `workflow` scope", so it is recognised by the message, not the status.
 */
function isWorkflowScopeRefusal(message: string): boolean {
  return /\bworkflow\b/i.test(message) && /\bscope\b/i.test(message);
}

/** A GitHub refusal carries the HTTP status of the answer: Octokit's `RequestError` and the mock both do. */
function isGitHubRefusal(error: unknown): error is Error & { status: number } {
  return error instanceof Error && typeof (error as { status?: unknown }).status === 'number';
}

/**
 * Runs one GitHub call and turns a GitHub refusal into `CiPublishError` with
 * GitHub's message (AC-31, AC-34). Any other failure, such as a missing token
 * (`ConfigError`) or a programming error, passes through unchanged: it is not
 * GitHub's answer and must not be reported as a 502 with its raw message.
 */
async function classified<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (!isGitHubRefusal(error)) throw error;
    throw new CiPublishError(isWorkflowScopeRefusal(error.message) ? 'workflow_scope' : 'github', error.message);
  }
}

/**
 * The install pull request over the GitHub adapter (AC-28, AC-29). The client
 * is resolved on use, like the other modules, so a token saved after startup
 * is picked up.
 */
export function createGitHubPullRequestPort(client: () => Promise<GitHubClient>): CiPullRequestPort {
  return {
    defaultBranch: (repo: CiRepoRef) =>
      classified(async () => (await (await client()).getRepository(repo)).default_branch),
    commit: (repo, input) =>
      classified(async () => {
        await (await client()).commitFiles(repo, input);
      }),
    findOpenPullRequest: (repo, branch) =>
      classified(async () => (await (await client()).findOpenPr(repo, branch))?.url ?? null),
    openPullRequest: (repo, input) => classified(async () => (await (await client()).openPullRequest(repo, input)).url),
  };
}
