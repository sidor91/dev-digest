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

/** Runs one GitHub call and turns any failure into `CiPublishError` with GitHub's message (AC-31, AC-34). */
async function classified<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new CiPublishError(isWorkflowScopeRefusal(message) ? 'workflow_scope' : 'github', message);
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
