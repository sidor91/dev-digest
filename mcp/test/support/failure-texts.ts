import { expect } from 'vitest';
import type { FailureKind } from '../../src/application/failures.js';

/** The details a Failure may carry. */
export interface Details {
  readonly retryAfterSeconds?: number;
  readonly runId?: string;
  readonly knownRepos?: readonly string[];
  readonly beforeStart?: boolean;
}

export interface FailureRow {
  /** Representative details for this kind. */
  readonly details?: Details;
  /** Every one must be in the text. */
  readonly contains: readonly (string | RegExp)[];
  /** None may be in the text. */
  readonly absent?: readonly RegExp[];
  /** The whole text, where the requirement quotes it. */
  readonly exact?: string;
}

export const RUN_ID = '44444444-4444-4444-8444-444444444444';

export const AGENT_NOT_FOUND = 'Agent not found. Call list_agents and pass an id from its result.';

export const REPO_AMBIGUOUS =
  'More than one repository in DevDigest matches this name. Remove the duplicate in DevDigest Studio, then call the tool again.';

const preparation = (tool: string): string =>
  `DevDigest may still be importing this repository's pull requests. Wait about a minute and call ${tool} again. If this repeats, check the GitHub token and open the repository's PR list in Studio.`;
export const PREPARATION_BEFORE_START = `No run was started. ${preparation('run_agent_on_pr')}`;
/** For a call that only read, so it must not lead to a paid run. */
export const PREPARATION_READ = preparation('get_findings');

export const RUN_OF_OTHER_AGENT =
  'This run_id belongs to another agent. Call get_findings with the same run_id and without agent.';
export const NO_AGENT_REVIEW =
  'This agent has no review and no active run on this pull request. Call get_findings without agent to see reviews of other agents. To review it with this agent, call run_agent_on_pr. Each run costs money.';

/** Claims that nothing was started, which must not be made when it cannot be known. */
const CLAIMS_NOTHING_STARTED = /no run (was|has been) started|nothing was started|did not start/i;

/**
 * What each failure must tell the model (plan section 6). The `Record` makes the
 * type check fail when a kind is added without a row.
 */
export const FAILURE_ROWS: Record<FailureKind, FailureRow> = {
  unavailable: { contains: ['./scripts/dev.sh', 'No run was started'] },
  no_response: {
    contains: ['DevDigest', /\brunning\b/i, /\bagain\b/i],
    absent: [CLAIMS_NOTHING_STARTED],
  },
  server_error: { contains: ['pnpm db:migrate', 'pnpm db:seed', 'server/'] },
  incompatible: { contains: ['DEVDIGEST_API_URL', /rebuild/i, 'mcp/'] },
  forbidden_host: { contains: ['http://127.0.0.1:', 'DEVDIGEST_API_URL'] },
  rate_limited: { details: { retryAfterSeconds: 4271 }, contains: [/\b4271\b/, 'did not start a run'] },
  invalid_repo: { contains: ['owner/name', 'git remote -v'] },
  repo_not_found: {
    details: { knownRepos: ['acme/payments-api', 'acme/web'] },
    contains: ['Studio', 'acme/payments-api', 'acme/web'],
  },
  repo_ambiguous: { contains: [], exact: REPO_AMBIGUOUS },
  pull_not_found: { contains: ['gh pr list --repo', 'GitHub token', /\b50\b/] },
  agent_not_found: { contains: [], exact: AGENT_NOT_FOUND },
  agent_disabled: { contains: ['Studio', 'list_agents'] },
  run_failed: {
    contains: ['Studio', /(do not|don't|never)\b[^.]*\bautomatically/i, /costs? money|\bpaid\b/i],
  },
  run_cancelled: { contains: [/\bask\b[^.]*\buser\b/i, /\bnew\b[^.]*\brun\b/i] },
  run_not_in_pull: {
    contains: [/get_findings\b[^.]*\bwithout\b[^.]*run_id|without\b[^.]*run_id\b[^.]*get_findings/i],
  },
  run_of_other_agent: { contains: [], exact: RUN_OF_OTHER_AGENT },
  no_agent_review: { contains: [], exact: NO_AGENT_REVIEW },
  review_deleted: { contains: [/\bdeleted\b/i, /\bask\b/i, /\bnew\b[^.]*\brun\b/i, /costs? money|\bpaid\b/i] },
  no_review: { contains: ['list_agents', 'run_agent_on_pr'] },
  preparation_timeout: { details: { beforeStart: true }, contains: [], exact: PREPARATION_BEFORE_START },
  start_unknown: {
    contains: [/may have\b[^.]*\bstarted/i, 'get_findings', /(do not|don't|never)\b[^.]*\b(again|another)\b/i],
    absent: [CLAIMS_NOTHING_STARTED],
  },
  status_unknown: {
    details: { runId: RUN_ID },
    contains: [RUN_ID, /\bstart\b/i, 'DevDigest', 'get_findings'],
    absent: [CLAIMS_NOTHING_STARTED],
  },
  internal: { contains: [/\blog\b/i, /internal error/i] },
};

export const FAILURE_KINDS = Object.keys(FAILURE_ROWS) as FailureKind[];

/** Asserts that a text tells the model what its kind requires. */
export function expectTextFor(text: string, kind: FailureKind, row: FailureRow = FAILURE_ROWS[kind]): void {
  expect(text.length, `${kind}: text length`).toBeGreaterThan(0);
  expect(text.length, `${kind}: text length`).toBeLessThanOrEqual(600);
  if (row.exact !== undefined) expect(text, kind).toBe(row.exact);
  for (const part of row.contains) {
    if (typeof part === 'string') expect(text, kind).toContain(part);
    else expect(text, kind).toMatch(part);
  }
  for (const part of row.absent ?? []) expect(text, kind).not.toMatch(part);
}
