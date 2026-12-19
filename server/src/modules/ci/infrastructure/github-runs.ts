import type { GitHubClient, WorkflowRunMeta } from '@devdigest/shared/adapters';
import { CiResultArtifact, CiRunMeta } from '@devdigest/shared';
import { RESULT_ARTIFACT_NAME, WORKFLOW_PATH } from '../domain/constants.js';
import {
  CiGitHubError,
  type CiActionsPort,
  type CiArtifactRead,
  type CiArtifactReader,
  type CiGitHubFailure,
  type CiWorkflowRun,
} from '../application/ports.js';
import { readResultArtifact } from './artifact-reader.js';

/**
 * Sorts a GitHub failure by Octokit's `status`, or by the adapter's
 * `artifact_too_large` code. Nothing from the error message is kept, so a
 * token GitHub echoes back never reaches a response or a log (AC-58).
 */
function failureOf(error: unknown): CiGitHubFailure {
  const { status, code } = (error ?? {}) as { status?: unknown; code?: unknown };
  if (code === 'artifact_too_large') return 'too_large';
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404 || status === 410) return 'not_found';
  return 'other';
}

async function classified<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw new CiGitHubError(failureOf(error));
  }
}

function toRun(run: WorkflowRunMeta): CiWorkflowRun {
  return {
    id: String(run.id),
    runAttempt: run.run_attempt,
    status: run.status,
    conclusion: run.conclusion,
    headSha: run.head_sha,
    htmlUrl: run.html_url,
    createdAt: run.created_at,
    repositoryFullName: run.repository_full_name,
    repositoryHtmlUrl: run.repository_html_url,
    headRepositoryFullName: run.head_repository_full_name,
    pullNumbers: run.pull_numbers,
  };
}

/**
 * The GitHub Actions reads of a collection over the GitHub adapter (AC-35,
 * AC-38). The client is resolved on use, so a token saved after startup is
 * picked up. No method reads Actions secrets (AC-25).
 */
export function createGitHubActionsPort(client: () => Promise<GitHubClient>): CiActionsPort {
  return {
    listRuns: (repo, query) =>
      classified(async () =>
        (
          await (await client()).listWorkflowRuns(repo, WORKFLOW_PATH, {
            event: 'pull_request',
            createdSince: query.since,
            perPage: query.limit,
          })
        ).map(toRun),
      ),
    repositoryExists: async (repo) => {
      try {
        await (await client()).getRepository(repo);
        return true;
      } catch (error) {
        const failure = failureOf(error);
        if (failure === 'not_found') return false;
        throw new CiGitHubError(failure);
      }
    },
    resultArtifacts: (repo, runId) =>
      classified(async () =>
        (await (await client()).listRunArtifacts(repo, Number(runId), RESULT_ARTIFACT_NAME))
          .filter((artifact) => artifact.name === RESULT_ARTIFACT_NAME)
          .map((artifact) => ({
            id: String(artifact.id),
            sizeInBytes: artifact.size_in_bytes,
            expired: artifact.expired,
          })),
      ),
    download: (repo, artifactId, maxBytes) =>
      classified(async () => (await client()).downloadArtifact(repo, Number(artifactId), maxBytes)),
  };
}

function toArtifactRead(zip: Uint8Array): CiArtifactRead {
  const read = readResultArtifact(zip);
  if (!read.ok) return { ok: false, reason: read.reason };
  const result: CiResultArtifact = read.result;
  const meta: CiRunMeta = read.meta;
  return {
    ok: true,
    content: {
      findingsCount: result.findings_count,
      critical: result.critical ?? null,
      warning: result.warning ?? null,
      suggestion: result.suggestion ?? null,
      costUsd: result.cost_usd,
      durationMs: result.duration_ms ?? null,
      meta: { commitSha: meta.commit_sha, repository: meta.repository, prNumber: meta.pr_number },
    },
  };
}

/** The artifact checks of AC-38 that need no GitHub data, behind the use-case port. */
export const ciArtifactReader: CiArtifactReader = { read: toArtifactRead };
