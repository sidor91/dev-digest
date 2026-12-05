export interface AgentRecord {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly model: string;
  readonly enabled: boolean;
  /** Average cost of priced runs. `null` means the cost is unknown, not zero. */
  readonly avgCostUsd: number | null;
}

/** Read port of the agent listing use case. */
export interface AgentDirectory {
  listAgents(signal: AbortSignal): Promise<readonly AgentRecord[]>;
}

export interface RepoRecord {
  readonly id: string;
  readonly owner: string;
  readonly name: string;
}

export interface PullRecord {
  readonly id: string;
  readonly number: number;
}

export interface CommitRecord {
  readonly sha: string;
  /** Author date. */
  readonly authoredAt: string | null;
}

export interface PullSnapshot {
  readonly id: string;
  readonly number: number;
  readonly headSha: string;
  readonly commits: readonly CommitRecord[];
}

export type RunStatus = 'running' | 'done' | 'failed' | 'cancelled' | 'unknown';

export interface RunRecord {
  readonly runId: string;
  readonly agentId: string | null;
  readonly agentName: string | null;
  readonly status: RunStatus;
  readonly startedAt: string | null;
  readonly score: number | null;
  readonly blockers: number | null;
}

export type Severity = 'CRITICAL' | 'WARNING' | 'SUGGESTION';

export type Verdict = 'request_changes' | 'approve' | 'comment';

export interface FindingRecord {
  readonly severity: Severity;
  readonly category: string;
  readonly file: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly title: string;
  readonly rationale: string;
  readonly suggestion: string | null;
  readonly confidence: number;
  readonly dismissed: boolean;
}

export interface ReviewRecord {
  readonly runId: string | null;
  readonly agentId: string | null;
  readonly agentName: string | null;
  readonly kind: string;
  readonly verdict: Verdict | null;
  readonly summary: string | null;
  readonly score: number | null;
  readonly createdAt: string;
  readonly findings: readonly FindingRecord[];
}

export interface ConventionRecord {
  readonly rule: string;
  readonly status: 'pending' | 'accepted' | 'rejected';
  readonly evidencePath: string | null;
  readonly evidenceStartLine: number | null;
  readonly evidenceEndLine: number | null;
}

/** Why a blast radius map is incomplete. */
export type BlastDegradedReason = 'flag_off' | 'index_failed' | 'index_partial' | 'repo_too_large' | 'no_data';

/** The blast radius of a pull request, with the route's own field names. */
export interface BlastRadiusRecord {
  readonly changed_symbols: readonly { readonly name: string; readonly file: string; readonly kind: string }[];
  readonly downstream: readonly {
    readonly symbol: string;
    readonly callers: readonly { readonly name: string; readonly file: string; readonly line: number }[];
    readonly endpoints_affected: readonly string[];
    readonly crons_affected: readonly string[];
  }[];
  readonly summary: string;
  /** True when the map is incomplete; then `reason` says why. Absent when the API leaves it out. */
  readonly degraded?: boolean;
  readonly reason?: BlastDegradedReason;
  /** Commit that the caller line numbers refer to. */
  readonly link_sha?: string;
}

/** Read port for the repositories known to DevDigest. */
export interface RepositoryDirectory {
  listRepos(signal: AbortSignal): Promise<readonly RepoRecord[]>;
}

/** Read port for pull requests. */
export interface PullDirectory {
  listPulls(repoId: string, signal: AbortSignal): Promise<readonly PullRecord[]>;
  getPull(pullId: string, signal: AbortSignal): Promise<PullSnapshot>;
}

/** The part of the pull request port a read tool gets: no single pull request. */
export type PullList = Pick<PullDirectory, 'listPulls'>;

/** Pull request ids that the process has resolved. */
export type PullIdCache = Map<string, string>;

/** Time as the application sees it. `sleep` is the only timer it may use. */
export interface Clock {
  /** Milliseconds, for measuring how long something has taken. */
  now(): number;
  /** Rejects when the signal aborts. */
  sleep(ms: number, signal: AbortSignal): Promise<void>;
}

/** Read port for the runs and reviews of a pull request. */
export interface ReviewHistory {
  listRuns(pullId: string, signal: AbortSignal): Promise<readonly RunRecord[]>;
  listReviews(pullId: string, signal: AbortSignal): Promise<readonly ReviewRecord[]>;
}

/** Read port for the coding conventions of a repository. */
export interface ConventionDirectory {
  listConventions(repoId: string, signal: AbortSignal): Promise<readonly ConventionRecord[]>;
}

/** Read port for the blast radius of a pull request. */
export interface BlastRadiusReader {
  getBlastRadius(pullId: string, signal: AbortSignal): Promise<BlastRadiusRecord>;
}

/**
 * The only port that changes anything: it starts a paid run. Kept apart from
 * the read ports so that a read tool cannot receive it. It takes no abort
 * signal because the run ID of a started review must not be lost.
 */
export interface ReviewStarter {
  startReview(pullId: string, agentId: string): Promise<{ readonly runId: string }>;
}
