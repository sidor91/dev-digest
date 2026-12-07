/**
 * - `unavailable`: DevDigest could not be reached, so nothing was sent to it.
 * - `no_response`: the connection failed and the request may have arrived.
 * - `server_error`: DevDigest failed while handling the request.
 * - `incompatible`: something answered, but not in the expected shape.
 * - `forbidden_host`: DevDigest refused the host or origin of the request.
 * - `rate_limited`: DevDigest is limiting requests.
 * - `invalid_repo`: the repository is not written as owner/name.
 * - `repo_not_found`, `pull_not_found`, `agent_not_found`: DevDigest does not have it.
 * - `repo_ambiguous`: more than one repository matches the name when case is ignored.
 * - `agent_disabled`: the agent exists but is switched off.
 * - `run_failed`, `run_cancelled`: how the review run ended.
 * - `run_not_in_pull`: the run belongs to another pull request, or to none.
 * - `run_of_other_agent`: the run was made by another agent than the one asked for.
 * - `no_agent_review`: the agent asked for has neither a review nor an active run.
 * - `review_deleted`: the run finished, but its review is gone.
 * - `no_review`: there is neither a review nor an active run.
 * - `preparation_timeout`: the pull request was not ready in time.
 * - `start_unknown`: a run may or may not have been started.
 * - `status_unknown`: a run was started, but its state could not be read.
 * - `internal`: a defect in this server.
 */
export type FailureKind =
  | 'unavailable'
  | 'no_response'
  | 'server_error'
  | 'incompatible'
  | 'forbidden_host'
  | 'rate_limited'
  | 'invalid_repo'
  | 'repo_not_found'
  | 'repo_ambiguous'
  | 'pull_not_found'
  | 'agent_not_found'
  | 'agent_disabled'
  | 'run_failed'
  | 'run_cancelled'
  | 'run_not_in_pull'
  | 'run_of_other_agent'
  | 'no_agent_review'
  | 'review_deleted'
  | 'no_review'
  | 'preparation_timeout'
  | 'start_unknown'
  | 'status_unknown'
  | 'internal';

/** Facts that make the next step specific. Each applies to some kinds only. */
export interface FailureDetails {
  readonly retryAfterSeconds?: number;
  readonly runId?: string;
  readonly knownRepos?: readonly string[];
  /** The call gave up before it asked for a run. */
  readonly beforeStart?: boolean;
  /** `defectName` of the error that this failure stands in for. For the log only. */
  readonly defect?: string;
}

/** An expected failure, classified so that tools can name the next step. */
export class Failure extends Error {
  override readonly name = 'Failure';
  readonly kind: FailureKind;
  readonly details: FailureDetails | undefined;

  constructor(kind: FailureKind, details?: FailureDetails) {
    super(kind);
    this.kind = kind;
    this.details = details;
  }
}

/**
 * The name of `error` when it is a defect and not an expected failure. The name
 * only, because a message may quote API data.
 */
export function defectName(error: unknown): string | undefined {
  if (error instanceof Failure) return error.kind === 'internal' ? error.name : undefined;
  return error instanceof Error ? error.name : typeof error;
}

/** How a run can end without a result. Each says what to do about it. */
const RUN_ENDINGS: ReadonlySet<FailureKind> = new Set(['run_failed', 'run_cancelled', 'review_deleted']);

/** Whether `error` says how a run ended, which is as much its result as a review. */
export const isRunEnding = (error: unknown): boolean => error instanceof Failure && RUN_ENDINGS.has(error.kind);
