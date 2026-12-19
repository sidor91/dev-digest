import type { CiFailOn, CiPostAs, CiTrigger, CiVerdict } from '../domain/constants.js';
import type { WorkflowViolation } from '../domain/workflow-rules.js';

/**
 * Ports of the Export to CI use cases. The infrastructure layer implements
 * them and `composition.ts` wires them. Types here are declared locally so
 * this layer stays free of zod, Drizzle and the shared wire contracts; the
 * HTTP layer maps them to the wire shapes. Timestamps are ISO 8601 strings.
 *
 * The store part comes from T5; the export sources, file codec, runner
 * bundle, secrets and GitHub publish ports from T6. T7 adds the collection
 * ports.
 */

export type CiTargetType = 'gha' | 'circle' | 'jenkins' | 'cli';

// ---- Installations ----

/** What an export records about the repository it installed into (AC-33). */
export interface InstallationDraft {
  workspaceId: string;
  agentId: string;
  repoId: string;
  /** The repository's full name, `owner/name`. */
  repoFullName: string;
  targetType: CiTargetType;
  /** The agent's `version` when the files were generated. */
  configVersion: number;
  ciFailOn: CiFailOn;
  postAs: CiPostAs;
  triggers: CiTrigger[];
  /** The install pull request, or null for a zip install. */
  prUrl: string | null;
  /** sha256 over the generated manifest and skill files (AC-54). */
  filesDigest: string;
}

/** The last collected run of an installation. */
export interface InstallationLastRun {
  verdict: CiVerdict;
  ranAt: string;
  githubUrl: string;
}

export interface InstallationView {
  id: string;
  agentId: string;
  agentName: string;
  repoId: string;
  repoFullName: string;
  targetType: CiTargetType;
  /** Derived (AC-52): `active` once a collected run that is a review links to the installation, else `pending`; a run still `running` or ended with no artifact does not count. */
  state: 'pending' | 'active';
  configVersion: number;
  ciFailOn: CiFailOn;
  postAs: CiPostAs;
  triggers: CiTrigger[];
  prUrl: string | null;
  filesDigest: string;
  installedAt: string;
  lastRun: InstallationLastRun | null;
}

/** The installation a replacement removed (AC-7, AC-33). */
export interface ReplacedInstallation {
  agentId: string;
  agentName: string;
}

export interface InstallationFilter {
  agentId?: string;
  repoId?: string;
}

// ---- Runs ----

/**
 * One GitHub workflow run as the collector saw it. `artifactAccepted` is true
 * only for a completed run whose artifact passed every check (AC-38): such a
 * run also gets an `agent_runs` row (AC-43); any other run gets none, and an
 * existing one is removed.
 */
export interface CiRunDraft {
  workspaceId: string;
  installationId: string | null;
  repoId: string | null;
  repoFullName: string;
  agentId: string | null;
  agentName: string;
  /** GitHub's numeric run ID, as a decimal string. */
  githubRunId: string;
  runAttempt: number;
  commitSha: string;
  prNumber: number | null;
  prUrl: string | null;
  githubUrl: string;
  ranAt: string;
  verdict: CiVerdict;
  errorReason: string | null;
  critical: number | null;
  warning: number | null;
  suggestion: number | null;
  findingsCount: number | null;
  costUsd: number | null;
  durationS: number | null;
  artifactAccepted: boolean;
}

export interface UpsertRunResult {
  /** The `ci_runs` row. */
  id: string;
  /** False when a newer attempt or a terminal verdict is already stored and nothing changed. */
  written: boolean;
  /** The linked `agent_runs` row, if any. */
  agentRunId: string | null;
}

/** What the collector needs to skip a run it already holds (AC-35). */
export interface StoredRunState {
  verdict: CiVerdict;
  runAttempt: number;
}

export interface CiRunView {
  id: string;
  installationId: string | null;
  repoId: string | null;
  repoFullName: string;
  prNumber: number | null;
  /** The title of the imported pull request, or null when it is not imported (AC-44). */
  prTitle: string | null;
  prUrl: string | null;
  commitSha: string;
  agentId: string | null;
  agentName: string;
  verdict: CiVerdict;
  errorReason: string | null;
  critical: number | null;
  warning: number | null;
  suggestion: number | null;
  findingsCount: number | null;
  costUsd: number | null;
  durationS: number | null;
  githubUrl: string;
  githubRunId: string;
  ranAt: string;
}

export interface RunFilter {
  agentId?: string;
  limit?: number;
}

/** Storage of installations and collected runs (plan T5). */
export interface CiStore {
  /**
   * Records `draft` as the one installation of its repository, deleting the
   * previous one in the same transaction. The old installation's runs stay
   * with the agent name recorded in them.
   */
  replaceInstallation(
    draft: InstallationDraft,
  ): Promise<{ installation: InstallationView; replaced: ReplacedInstallation | null }>;

  listInstallations(workspaceId: string, filter?: InstallationFilter): Promise<InstallationView[]>;

  /** Inserts or updates the run keyed by `(workspace, GitHub run ID)` (AC-36). */
  upsertRun(draft: CiRunDraft): Promise<UpsertRunResult>;

  /** Removes a stored run and its `agent_runs` row (AC-67). Returns whether a row existed. */
  deleteRun(workspaceId: string, githubRunId: string): Promise<boolean>;

  runState(workspaceId: string, githubRunId: string): Promise<StoredRunState | null>;

  /** Newest first. */
  listRuns(workspaceId: string, filter?: RunFilter): Promise<CiRunView[]>;
}

// ---- Export sources (T6) ----

/** The agent as an export reads it, scoped to the workspace. */
export interface CiAgent {
  id: string;
  name: string;
  provider: string;
  model: string;
  systemPrompt: string;
  strategy: string;
  ciFailOn: CiFailOn;
  /** The agent's config version, recorded as the installation's `config_version` (AC-33). */
  version: number;
}

/** A repository added to DevDigest, scoped to the workspace. */
export interface CiRepo {
  id: string;
  owner: string;
  name: string;
  /** `owner/name`. */
  fullName: string;
}

export interface CiSkill {
  name: string;
  body: string;
}

/** Reads what an export is generated from. Every read is limited to the workspace. */
export interface CiAgentSource {
  agent(workspaceId: string, agentId: string): Promise<CiAgent | undefined>;
  repo(workspaceId: string, repoId: string): Promise<CiRepo | undefined>;
  /** Skills whose link and skill are both enabled, in link order (AC-8). */
  enabledSkills(workspaceId: string, agentId: string): Promise<CiSkill[]>;
}

export interface CiTextFile {
  path: string;
  contents: string;
}

export interface CiGeneratedFile extends CiTextFile {
  editable: boolean;
}

/** The generated files of one export, without the runner (AC-8). */
export interface CiFileSet {
  files: CiGeneratedFile[];
  /** Path of the one editable file, the workflow. */
  workflowPath: string;
  /** sha256 over the manifest and skill files (AC-54). */
  digest: string;
}

export interface CiFileInput {
  agent: CiAgent;
  skills: readonly CiSkill[];
  triggers: readonly CiTrigger[];
  postAs: CiPostAs;
}

/** File generation, the workflow rules and the zip, implemented in infrastructure. */
export interface CiFileCodec {
  generate(input: CiFileInput): CiFileSet;
  /** Every rule of AC-27 the workflow text breaks; empty when it keeps them all. */
  checkWorkflow(text: string): WorkflowViolation[];
  /** The path of the first file that contains one of `secretValues` verbatim, or null (AC-58). */
  fileWithKnownSecret(files: readonly CiTextFile[], secretValues: readonly string[]): string | null;
  zip(files: readonly CiTextFile[]): Uint8Array;
}

/** The built agent-runner copied under `.devdigest/runner/` (AC-8, AC-19). */
export type RunnerBundleView =
  | { available: true; files: CiTextFile[]; fileCount: number; totalBytes: number }
  | { available: false; fileCount: 0; totalBytes: 0 };

export interface RunnerBundleSource {
  read(): Promise<RunnerBundleView>;
}

// ---- Install pull request (T6) ----

export interface CiRepoRef {
  owner: string;
  name: string;
}

/**
 * Why GitHub refused a publish step. `workflow_scope` is the refusal to write
 * under `.github/workflows/` without the `workflow` scope (AC-31); everything
 * else is `github`, shown with GitHub's message (AC-34).
 */
export type CiPublishFailure = 'workflow_scope' | 'github';

export class CiPublishError extends Error {
  readonly code = 'ci_publish_failed';
  constructor(
    readonly failure: CiPublishFailure,
    /** GitHub's own message; the use case removes configured secret values before showing it. */
    readonly githubMessage: string,
  ) {
    super(githubMessage);
    this.name = 'CiPublishError';
  }
}

/** The GitHub calls of an install by pull request. Each throws `CiPublishError` on a GitHub refusal. */
export interface CiPullRequestPort {
  defaultBranch(repo: CiRepoRef): Promise<string>;
  /**
   * One commit with `files` on `branch`, created from `base` when missing, else
   * on top of it (AC-28, AC-29). Files under `replaceFolders` that are not in
   * `files` are deleted.
   */
  commit(
    repo: CiRepoRef,
    input: { branch: string; base: string; message: string; files: CiTextFile[]; replaceFolders: string[] },
  ): Promise<void>;
  /** The URL of the open pull request from `branch`, if any (AC-29). */
  findOpenPullRequest(repo: CiRepoRef, branch: string): Promise<string | null>;
  openPullRequest(repo: CiRepoRef, input: { title: string; head: string; base: string; body: string }): Promise<string>;
}

/**
 * Progress of an install by pull request (AC-68). Lines name the step and the
 * branch only: never a token, a secret value or file contents (AC-58).
 */
export type CiProgress = (message: string) => void;

/** Configured secrets, read only to keep them out of files and messages (AC-58). */
export interface CiSecrets {
  /** Every configured secret value: provider keys and the GitHub token. Never logged or returned. */
  values(): Promise<string[]>;
  hasGithubToken(): Promise<boolean>;
}

// ---- Collection (T7) ----

/** One GitHub Actions run of the DevDigest workflow, as the collector reads it. */
export interface CiWorkflowRun {
  /** GitHub's numeric run ID, as a decimal string. */
  id: string;
  runAttempt: number;
  /** `queued`, `in_progress`, `completed`, … */
  status: string;
  conclusion: string | null;
  headSha: string;
  htmlUrl: string;
  createdAt: string;
  /** The repository GitHub reports the run in, `owner/name`. */
  repositoryFullName: string;
  repositoryHtmlUrl: string;
  /** The repository of the run's head commit; null when GitHub does not report it. */
  headRepositoryFullName: string | null;
  pullNumbers: number[];
}

export interface CiRunArtifact {
  id: string;
  sizeInBytes: number;
  expired: boolean;
}

/**
 * Why a GitHub read failed: the token was rejected (401), has no access
 * (403), the resource is not there (404, 410), the artifact is over the
 * download cap, or anything else.
 */
export type CiGitHubFailure = 'unauthorized' | 'forbidden' | 'not_found' | 'too_large' | 'other';

export class CiGitHubError extends Error {
  readonly code = 'ci_github_failed';
  constructor(readonly failure: CiGitHubFailure) {
    super(`GitHub read failed: ${failure}`);
    this.name = 'CiGitHubError';
  }
}

/** The GitHub Actions reads of a collection (AC-35, AC-38). Each throws `CiGitHubError`. */
export interface CiActionsPort {
  /** Pull request runs of the DevDigest workflow created on or after `since` (`YYYY-MM-DD`), newest first. */
  listRuns(repo: CiRepoRef, query: { since: string; limit: number }): Promise<CiWorkflowRun[]>;
  /** Whether the repository exists for the token. */
  repositoryExists(repo: CiRepoRef): Promise<boolean>;
  /** The run's artifacts named `devdigest-result`. */
  resultArtifacts(repo: CiRepoRef, runId: string): Promise<CiRunArtifact[]>;
  /** The artifact's zip bytes; `CiGitHubError('too_large')` once it is known to pass `maxBytes`. */
  download(repo: CiRepoRef, artifactId: string, maxBytes: number): Promise<Uint8Array>;
}

/** What an accepted artifact contributes to a run (AC-42). */
export interface CiArtifactContent {
  findingsCount: number;
  critical: number | null;
  warning: number | null;
  suggestion: number | null;
  costUsd: number | null;
  durationMs: number | null;
  meta: { commitSha: string; repository: string; prNumber: number };
}

/** Archive, schema and secret checks of AC-38; `reason` is a fixed text that quotes nothing from the archive. */
export type CiArtifactRead = { ok: true; content: CiArtifactContent } | { ok: false; reason: string };

export interface CiArtifactReader {
  read(zip: Uint8Array): CiArtifactRead;
}

/**
 * One log entry per collected repository (spec Non-functional, Logging):
 * counts and fixed reasons only, never a token or artifact contents (AC-58).
 */
export interface CiCollectionLogEntry {
  repo: string;
  runs: number;
  accepted: number;
  rejected: number;
  reasons: string[];
  error: string | null;
}

export type CiCollectionLog = (entry: CiCollectionLogEntry) => void;
