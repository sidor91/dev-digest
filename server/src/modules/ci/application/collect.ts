import {
  ARTIFACT_MAX_UNCOMPRESSED_BYTES,
  ARTIFACT_MISSING_REASON,
  COLLECTION_RUN_LIMIT,
  COLLECTION_WINDOW_DAYS,
  FORK_ERROR_REASON,
} from '../domain/constants.js';
import { ciVerdict } from '../domain/verdict.js';
import { CiGitHubError } from './ports.js';
import type {
  CiActionsPort,
  CiAgentSource,
  CiArtifactContent,
  CiArtifactRead,
  CiArtifactReader,
  CiCollectionLog,
  CiCollectionLogEntry,
  CiGitHubFailure,
  CiRepoRef,
  CiRunDraft,
  CiSecrets,
  CiStore,
  CiWorkflowRun,
  InstallationView,
} from './ports.js';

export interface CiCollectDeps {
  store: CiStore;
  actions: CiActionsPort;
  artifacts: CiArtifactReader;
  log: CiCollectionLog;
  secrets: Pick<CiSecrets, 'hasGithubToken'>;
  /** The current time; injectable for the 30-day window. */
  now?: () => Date;
}

export interface CiCollectSummary {
  /** Runs written (inserted or changed) by this collection. */
  collected: number;
  /** One entry per repository whose collection failed (AC-45). */
  errors: { repo: string; reason: string }[];
}

/**
 * The zip may be a little larger than its uncompressed contents (headers of
 * up to 64 entries), so the download cap leaves 64 KB over the 256 KB limit;
 * the reader then applies the exact limit (AC-38).
 */
export const ARTIFACT_MAX_DOWNLOAD_BYTES = ARTIFACT_MAX_UNCOMPRESSED_BYTES + 64 * 1024;

const DAY_MS = 24 * 60 * 60 * 1000;

function repoRef(fullName: string): CiRepoRef {
  const [owner = '', name = ''] = fullName.split('/');
  return { owner, name };
}

/** Collect the runs of every installation of the workspace, or of one agent (AC-35). */
export async function collectCiRuns(
  deps: CiCollectDeps,
  workspaceId: string,
  filter: { agentId?: string } = {},
): Promise<CiCollectSummary> {
  const installations = await deps.store.listInstallations(workspaceId, filter);
  const now = (deps.now ?? (() => new Date()))();
  const since = new Date(now.getTime() - COLLECTION_WINDOW_DAYS * DAY_MS).toISOString().slice(0, 10);
  if (!(await deps.secrets.hasGithubToken())) {
    return {
      collected: 0,
      errors: installations.map((installation) => ({ repo: installation.repoFullName, reason: REPOSITORY_FAILED.noToken })),
    };
  }
  // One repository's failure does not stop the others (AC-45).
  const tallies = await Promise.all(
    installations.map(async (installation) => {
      const tally = newTally();
      try {
        await collectInstallation(deps, workspaceId, installation, since, tally);
      } catch (error) {
        if (!(error instanceof CiGitHubError)) throw error;
        tally.error = repositoryReason(error.failure);
      }
      const { written, ...counts } = tally;
      deps.log({ repo: installation.repoFullName, ...counts });
      return { repo: installation.repoFullName, written, error: tally.error };
    }),
  );
  return {
    collected: tallies.reduce((sum, tally) => sum + tally.written, 0),
    errors: tallies.flatMap(({ repo, error }) => (error === null ? [] : [{ repo, reason: error }])),
  };
}

/** What one repository's collection did: the log entry plus the runs written. */
type Tally = Omit<CiCollectionLogEntry, 'repo'> & { written: number };

const newTally = (): Tally => ({ runs: 0, accepted: 0, rejected: 0, reasons: [], error: null, written: 0 });

/** Collect the installations of one agent of the workspace (AC-35); `null` when the agent is not in it. */
export async function collectAgentCiRuns(
  deps: CiCollectDeps & { source: Pick<CiAgentSource, 'agent'> },
  workspaceId: string,
  agentId: string,
): Promise<CiCollectSummary | null> {
  if (!(await deps.source.agent(workspaceId, agentId))) return null;
  return collectCiRuns(deps, workspaceId, { agentId });
}

/** Fixed reasons of a repository whose collection failed (AC-45); GitHub's own text is never shown. */
export const REPOSITORY_FAILED = {
  noToken: 'GitHub token is not configured',
  unauthorized: 'GitHub rejected the token',
  forbidden: 'The GitHub token has no access to Actions in this repository',
  notFound: 'Repository not found on GitHub',
  other: 'GitHub request failed',
} as const;

export function repositoryReason(failure: CiGitHubFailure): string {
  switch (failure) {
    case 'unauthorized':
      return REPOSITORY_FAILED.unauthorized;
    case 'forbidden':
      return REPOSITORY_FAILED.forbidden;
    case 'not_found':
      return REPOSITORY_FAILED.notFound;
    default:
      return REPOSITORY_FAILED.other;
  }
}

/**
 * Lists the runs of the DevDigest workflow. GitHub answers 404 both for a missing
 * repository and for a workflow file that is not on the default branch yet
 * (the install pull request is not merged); the repository read tells them apart.
 */
async function listRuns(deps: CiCollectDeps, repo: CiRepoRef, since: string): Promise<CiWorkflowRun[]> {
  try {
    return await deps.actions.listRuns(repo, { since, limit: COLLECTION_RUN_LIMIT });
  } catch (error) {
    if (!(error instanceof CiGitHubError) || error.failure !== 'not_found') throw error;
    if (await deps.actions.repositoryExists(repo)) return [];
    throw error;
  }
}

async function collectInstallation(
  deps: CiCollectDeps,
  workspaceId: string,
  installation: InstallationView,
  since: string,
  tally: Tally,
): Promise<void> {
  const repo = repoRef(installation.repoFullName);
  const runs = await listRuns(deps, repo, since);
  tally.runs = runs.length;
  for (const run of runs) {
    if (await alreadyFinished(deps.store, workspaceId, run)) continue;
    const draft = await draftFor(deps, workspaceId, installation, repo, run);
    if (draft === null) {
      if (await deps.store.deleteRun(workspaceId, run.id)) tally.written += 1;
      continue;
    }
    if (draft.artifactAccepted) tally.accepted += 1;
    if (draft.verdict === 'error' && !draft.artifactAccepted) {
      tally.rejected += 1;
      if (draft.errorReason) tally.reasons.push(draft.errorReason);
    }
    if ((await deps.store.upsertRun(draft)).written) tally.written += 1;
  }
}

/** A completed run whose verdict for the same attempt is stored needs no second download (AC-36). */
async function alreadyFinished(store: CiStore, workspaceId: string, run: CiWorkflowRun): Promise<boolean> {
  if (run.status !== 'completed') return false;
  const stored = await store.runState(workspaceId, run.id);
  return stored !== null && stored.verdict !== 'running' && stored.runAttempt === run.runAttempt;
}

const GITHUB_ORIGIN = 'https://github.com/';

/** `url` when it is a GitHub page, else null: links come from GitHub's answers and are shown as links (AC-59). */
export function githubLink(url: string): string | null {
  return url.startsWith(GITHUB_ORIGIN) ? url : null;
}

/** The fields every recorded run has; the verdict and the artifact's numbers come on top. */
function baseDraft(workspaceId: string, installation: InstallationView, run: CiWorkflowRun, prNumber: number | null) {
  return {
    workspaceId,
    installationId: installation.id,
    repoId: installation.repoId,
    repoFullName: installation.repoFullName,
    agentId: installation.agentId,
    agentName: installation.agentName,
    githubRunId: run.id,
    runAttempt: run.runAttempt,
    commitSha: run.headSha,
    prNumber,
    prUrl: prNumber === null ? null : githubLink(`${run.repositoryHtmlUrl}/pull/${prNumber}`),
    // The column is required; an empty link is shown without a link.
    githubUrl: githubLink(run.htmlUrl) ?? '',
    ranAt: run.createdAt,
  };
}

const sameRepository = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Plan decision D1: a run is from a fork when its head repository differs
 * from the repository GitHub reports the run in, ignoring case. A missing
 * head repository (a deleted fork) counts as a fork.
 */
export function isForkRun(run: Pick<CiWorkflowRun, 'repositoryFullName' | 'headRepositoryFullName'>): boolean {
  return run.headRepositoryFullName === null || !sameRepository(run.headRepositoryFullName, run.repositoryFullName);
}

/** Fixed reasons of rejected runs; none quotes the artifact or GitHub's text (AC-39, AC-58). */
export const REJECTED = {
  commit: "The artifact's commit does not match the run's head commit",
  metaRepository: 'The artifact names another repository',
  runRepository: 'GitHub reports the run in another repository',
  tooLarge: `The artifact archive is larger than ${ARTIFACT_MAX_DOWNLOAD_BYTES / 1024} KB`,
  missing: ARTIFACT_MISSING_REASON,
} as const;

/**
 * The commit and repository checks of AC-38 that need GitHub's data: the
 * metadata's commit equals the run's head commit, and its repository is the
 * installation's, ignoring case. Returns the reason of the first failure.
 */
export function identityMismatch(
  meta: CiArtifactContent['meta'],
  run: Pick<CiWorkflowRun, 'headSha'>,
  installation: Pick<InstallationView, 'repoFullName'>,
): string | null {
  if (meta.commitSha !== run.headSha) return REJECTED.commit;
  if (!sameRepository(meta.repository, installation.repoFullName)) return REJECTED.metaRepository;
  return null;
}

/**
 * Downloads and reads the run's artifact within the size cap; a refusal
 * carries a fixed reason. `missing` when the run has no live
 * `devdigest-result` artifact, including one GitHub no longer serves.
 */
async function readArtifact(
  deps: CiCollectDeps,
  repo: CiRepoRef,
  run: CiWorkflowRun,
): Promise<CiArtifactRead | { ok: false; missing: true }> {
  const artifact = (await deps.actions.resultArtifacts(repo, run.id)).find((a) => !a.expired);
  if (!artifact) return { ok: false, missing: true };
  if (artifact.sizeInBytes > ARTIFACT_MAX_DOWNLOAD_BYTES) return { ok: false, reason: REJECTED.tooLarge };
  let zip: Uint8Array;
  try {
    zip = await deps.actions.download(repo, artifact.id, ARTIFACT_MAX_DOWNLOAD_BYTES);
  } catch (error) {
    if (!(error instanceof CiGitHubError)) throw error;
    if (error.failure === 'too_large') return { ok: false, reason: REJECTED.tooLarge };
    if (error.failure === 'not_found') return { ok: false, missing: true };
    throw error;
  }
  return deps.artifacts.read(zip);
}

type BaseDraft = ReturnType<typeof baseDraft>;

/** A run with no accepted artifact: no counts or cost from it (AC-39) and no `agent_runs` row (AC-43). */
function withoutArtifact(base: BaseDraft, verdict: 'running' | 'error', errorReason: string | null): CiRunDraft {
  return {
    ...base,
    verdict,
    errorReason,
    critical: null,
    warning: null,
    suggestion: null,
    findingsCount: null,
    costUsd: null,
    durationS: null,
    artifactAccepted: false,
  };
}

/**
 * What to record for one run, in the order of the checks of AC-38..AC-40 and
 * AC-67; `null` means the run is not recorded and any stored row is removed.
 */
async function draftFor(
  deps: CiCollectDeps,
  workspaceId: string,
  installation: InstallationView,
  repo: CiRepoRef,
  run: CiWorkflowRun,
): Promise<CiRunDraft | null> {
  const base = baseDraft(workspaceId, installation, run, run.pullNumbers[0] ?? null);
  // Fork runs get no secrets; their artifacts are never read (AC-40).
  if (isForkRun(run)) return withoutArtifact(base, 'error', FORK_ERROR_REASON);
  if (!sameRepository(run.repositoryFullName, installation.repoFullName)) {
    return withoutArtifact(base, 'error', REJECTED.runRepository);
  }
  if (run.status !== 'completed') return withoutArtifact(base, 'running', null);
  const read = await readArtifact(deps, repo, run);
  if (!read.ok && 'missing' in read) {
    // A successful run without a result ended without a review, as the install pull request's run does (AC-67).
    return run.conclusion === 'success' ? null : withoutArtifact(base, 'error', REJECTED.missing);
  }
  if (!read.ok) return withoutArtifact(base, 'error', read.reason);
  const mismatch = identityMismatch(read.content.meta, run, installation);
  if (mismatch) return withoutArtifact(base, 'error', mismatch);
  const { content } = read;
  return {
    ...baseDraft(workspaceId, installation, run, run.pullNumbers[0] ?? content.meta.prNumber),
    verdict: ciVerdict({ counts: content, failOn: installation.ciFailOn, conclusion: run.conclusion }),
    errorReason: null,
    critical: content.critical ?? 0,
    warning: content.warning ?? 0,
    suggestion: content.suggestion ?? 0,
    findingsCount: content.findingsCount,
    costUsd: content.costUsd,
    durationS: content.durationMs === null ? null : content.durationMs / 1000,
    artifactAccepted: true,
  };
}
