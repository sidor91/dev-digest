import type { CiFailOn, CiPostAs, CiTrigger, CiVerdict } from '../domain/constants.js';

/**
 * Ports of the Export to CI use cases. The infrastructure layer implements
 * them and `composition.ts` wires them. Types here are declared locally so
 * this layer stays free of zod, Drizzle and the shared wire contracts; the
 * HTTP layer maps them to the wire shapes. Timestamps are ISO 8601 strings.
 *
 * This file holds the store part (T5). Later tasks add the agent source,
 * bundle, GitHub publish, progress and collection ports.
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
  /** Derived: `active` once a collected run links to the installation (AC-52), else `pending`. */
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
