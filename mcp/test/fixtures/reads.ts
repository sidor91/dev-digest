/**
 * Responses of the read routes with every field the real API sends
 * (server/src/vendor/shared/contracts and the handlers under
 * server/src/modules/{repos,pulls,reviews,conventions}). The canary strings sit
 * in fields the MCP server does not consume and must never pass on.
 */
import { SECURITY_ID } from './agents.js';

export const READ_CANARY = 'CANARY-dropped';

export const REPO_ID = 'aaaaaaaa-0001-4aaa-8aaa-aaaaaaaaaaaa';
export const OTHER_REPO_ID = 'aaaaaaaa-0002-4aaa-8aaa-aaaaaaaaaaaa';
export const PULL_ID = 'bbbbbbbb-0001-4bbb-8bbb-bbbbbbbbbbbb';
export const RUN_ID = 'cccccccc-0001-4ccc-8ccc-cccccccccccc';
const runId = (n: number) => `cccccccc-000${n}-4ccc-8ccc-cccccccccccc`;

const c = (field: string) => `${READ_CANARY}-${field}`;

export const apiRepos = [
  {
    id: REPO_ID,
    workspace_id: c('workspace'),
    owner: 'acme',
    name: 'payments-api',
    full_name: c('full-name'),
    default_branch: c('default-branch'),
    clone_path: `/Users/${c('home')}/clones/acme/payments-api`,
    last_polled_at: c('polled'),
    created_by: c('user'),
  },
  {
    id: OTHER_REPO_ID,
    workspace_id: c('workspace'),
    owner: 'acme',
    name: 'web',
    full_name: c('full-name'),
    default_branch: 'main',
    clone_path: null,
    last_polled_at: null,
    created_by: null,
  },
];
export const repoRecords = [
  { id: REPO_ID, owner: 'acme', name: 'payments-api' },
  { id: OTHER_REPO_ID, owner: 'acme', name: 'web' },
];

const pullMeta = {
  id: PULL_ID,
  number: 482,
  title: c('title'),
  author: c('author'),
  branch: c('branch'),
  base: c('base'),
  head_sha: 'a1b2c3d4e5f6',
  additions: 40,
  deletions: 2,
  files_count: 1,
  status: 'needs_review',
  opened_at: '2026-11-29T09:00:00.000Z',
  updated_at: '2026-11-30T10:00:00.000Z',
};

export const apiPulls = [
  { ...pullMeta, score: null, cost_usd: null, cost_is_partial: false, cost_is_estimated: false },
];
export const pullRecords = [{ id: PULL_ID, number: 482 }];

export const apiPullDetail = {
  ...pullMeta,
  base_sha: c('base-sha'),
  body: c('body'),
  files: [{ path: c('path'), additions: 40, deletions: 2, patch: c('patch') }],
  commits: [
    { sha: 'a1b2c3d4e5f6', message: c('message'), author: c('commit-author'), committed_at: '2026-11-30T10:00:00.000Z' },
    { sha: '0f9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e', message: c('message'), author: c('commit-author'), committed_at: null },
    { sha: '123456789abc', message: c('message'), author: c('commit-author') },
  ],
  linked_issue: { number: 7, title: c('issue-title'), body: c('issue-body'), state: 'open' },
};
export const pullSnapshot = {
  id: PULL_ID,
  number: 482,
  headSha: 'a1b2c3d4e5f6',
  commits: [
    { sha: 'a1b2c3d4e5f6', authoredAt: '2026-11-30T10:00:00.000Z' },
    { sha: '0f9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e', authoredAt: null },
    { sha: '123456789abc', authoredAt: null },
  ],
};

export const apiRun = {
  run_id: RUN_ID,
  agent_id: SECURITY_ID,
  agent_name: 'Security Reviewer',
  provider: c('provider'),
  model: c('model'),
  status: 'done',
  error: c('error'),
  duration_ms: 41000,
  tokens_in: 1200,
  tokens_out: 300,
  cost_usd: 0.0421,
  cost_source: 'reported',
  findings_count: 3,
  grounding: c('grounding'),
  ran_at: '2026-11-30T11:00:00.000Z',
  score: 61,
  blockers: 1,
};
export const runRecord = {
  runId: RUN_ID,
  agentId: SECURITY_ID,
  agentName: 'Security Reviewer',
  status: 'done',
  startedAt: '2026-11-30T11:00:00.000Z',
  score: 61,
  blockers: 1,
};
/** A running run first, then the finished one, as the API orders them. */
export const apiRuns = [
  {
    ...apiRun,
    run_id: runId(2),
    status: 'running',
    error: null,
    duration_ms: null,
    tokens_in: null,
    tokens_out: null,
    cost_usd: null,
    cost_source: null,
    findings_count: null,
    grounding: null,
    score: null,
    blockers: null,
  },
  apiRun,
];
export const runRecords = [{ ...runRecord, runId: runId(2), status: 'running', score: null, blockers: null }, runRecord];

const apiFinding = {
  id: c('finding-id'),
  severity: 'CRITICAL',
  category: 'security',
  title: 'Hardcoded key',
  file: 'src/config.ts',
  start_line: 12,
  end_line: 14,
  rationale: 'The key is committed.',
  suggestion: 'Read it from the environment.',
  confidence: 0.92,
  kind: 'lethal_trifecta',
  trifecta_components: ['private_data_access'],
  evidence: [{ component: 'exfil_path', file: c('evidence-file'), line: 3 }],
  review_id: c('review-id'),
  accepted_at: c('accepted-at'),
  dismissed_at: null,
};
const findingRecord = {
  severity: 'CRITICAL',
  category: 'security',
  file: 'src/config.ts',
  startLine: 12,
  endLine: 14,
  title: 'Hardcoded key',
  rationale: 'The key is committed.',
  suggestion: 'Read it from the environment.',
  confidence: 0.92,
  dismissed: false,
};

export const apiReview = {
  id: c('review-id'),
  pr_id: c('pr-id'),
  agent_id: SECURITY_ID,
  run_id: RUN_ID,
  agent_name: 'Security Reviewer',
  kind: 'review',
  verdict: 'request_changes',
  summary: 'One blocker.',
  score: 61,
  model: c('review-model'),
  created_at: '2026-11-30T11:01:00.000Z',
  findings: [
    apiFinding,
    { ...apiFinding, severity: 'WARNING', suggestion: null, dismissed_at: '2026-11-30T12:00:00.000Z' },
    { ...apiFinding, severity: 'SUGGESTION', category: 'style', trifecta_components: null, evidence: null },
  ],
};
export const reviewRecord = {
  runId: RUN_ID,
  agentId: SECURITY_ID,
  agentName: 'Security Reviewer',
  kind: 'review',
  verdict: 'request_changes',
  summary: 'One blocker.',
  score: 61,
  createdAt: '2026-11-30T11:01:00.000Z',
  findings: [
    findingRecord,
    { ...findingRecord, severity: 'WARNING', suggestion: null, dismissed: true },
    { ...findingRecord, severity: 'SUGGESTION', category: 'style' },
  ],
};
/** A seeded review: no run, no agent, nothing but its kind and date. */
export const apiSeedReview = {
  id: c('review-id'),
  pr_id: c('pr-id'),
  agent_id: null,
  run_id: null,
  agent_name: null,
  kind: 'summary',
  verdict: null,
  summary: null,
  score: null,
  model: null,
  created_at: '2026-11-01T00:00:00.000Z',
  findings: [],
};
export const seedReviewRecord = {
  runId: null,
  agentId: null,
  agentName: null,
  kind: 'summary',
  verdict: null,
  summary: null,
  score: null,
  createdAt: '2026-11-01T00:00:00.000Z',
  findings: [],
};

export const apiConvention = {
  id: c('convention-id'),
  rule: 'Store money in cents.',
  status: 'accepted',
  confidence: 0.8,
  evidence_path: 'src/money.ts',
  evidence_snippet: c('snippet'),
  evidence_start_line: 12,
  evidence_end_line: 18,
  evidence_sha: c('evidence-sha'),
};
export const apiConventions = [
  apiConvention,
  {
    ...apiConvention,
    rule: 'Name handlers after routes.',
    status: 'pending',
    confidence: null,
    evidence_path: null,
    evidence_snippet: null,
    evidence_start_line: null,
    evidence_end_line: null,
    evidence_sha: null,
  },
  { ...apiConvention, rule: 'Use tabs.', status: 'rejected' },
];
const conventionRecord = {
  rule: 'Store money in cents.',
  status: 'accepted',
  evidencePath: 'src/money.ts',
  evidenceStartLine: 12,
  evidenceEndLine: 18,
};
export const conventionRecords = [
  conventionRecord,
  {
    rule: 'Name handlers after routes.',
    status: 'pending',
    evidencePath: null,
    evidenceStartLine: null,
    evidenceEndLine: null,
  },
  { ...conventionRecord, rule: 'Use tabs.', status: 'rejected' },
];

/**
 * `GET /pulls/:id/blast` (server/src/modules/blast/http/routes.ts), the route's own
 * field names. The canary sits in a field the MCP server does not consume.
 */
export const apiBlastRadius = {
  changed_symbols: [
    { name: 'rateLimit', file: 'src/rate.ts', kind: 'function' },
    { name: 'unusedHelper', file: 'src/util.ts', kind: 'function' },
  ],
  downstream: [
    {
      symbol: 'rateLimit',
      callers: [
        { name: 'runNightly', file: 'src/jobs/nightly.ts', line: 7 },
        { name: 'publicRouter', file: 'src/routes/public.ts', line: 23 },
      ],
      endpoints_affected: ['GET /public'],
      crons_affected: ['0 * * * *'],
    },
  ],
  summary: '2 symbols \u00b7 2 callers \u00b7 1 endpoint \u00b7 1 cron',
  degraded: false,
  link_sha: 'a1b2c3d4e5f6',
};
export const blastRadiusRecord = structuredClone(apiBlastRadius);

/** A degraded map: nothing downstream, and the reason why. */
export const apiBlastRadiusDegraded = {
  changed_symbols: [],
  downstream: [],
  summary: '0 symbols \u00b7 0 callers \u00b7 0 endpoints \u00b7 0 crons',
  degraded: true,
  reason: 'index_partial',
  link_sha: 'a1b2c3d4e5f6',
};
export const blastRadiusDegradedRecord = structuredClone(apiBlastRadiusDegraded);

/**
 * Every field of the server `BlastRadius` contract at once, for the drift check: populated
 * lists, so that nested fields are exercised, and the three optional fields, `reason` included.
 */
export const apiBlastRadiusAllFields = { ...structuredClone(apiBlastRadius), degraded: true, reason: 'index_partial' };
