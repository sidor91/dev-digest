/**
 * A server with `run_agent_on_pr` and ports that a test can replace, and with a
 * clock that runs fast: the real API adapter against the fake API. Routes and
 * the allowlist row come from plan section 3. The composed server is covered in
 * run-agent-on-pr-composed.test.ts and run-agent-on-pr-allowlist.test.ts.
 */
import { McpServer } from '@modelcontextprotocol/server';
import { expect } from 'vitest';
import { DevDigestApi } from '../../src/api/client.js';
import type { Clock } from '../../src/application/ports.js';
import {
  type ReviewRun,
  type ReviewRunOutcome,
  type ReviewRunPorts,
  type ReviewRunProgress,
  type ReviewRunRequest,
  runAgentOnPull,
} from '../../src/application/review-run.js';
import { createRunLedger } from '../../src/application/run-ledger.js';
import { registerGetFindings } from '../../src/tools/get-findings.js';
import { registerRunAgentOnPr } from '../../src/tools/run-agent-on-pr.js';
import { FakeApi, type RecordedRequest, type Scripted } from '../fake-api.js';
import { apiAgents, SECURITY_ID, securityReviewer } from '../fixtures/agents.js';
import { findingRow, PULLS, REPOS, reviewRow, runRow, runUuid } from '../fixtures/history.js';
import { apiPullDetail, PULL_ID, REPO_ID } from '../fixtures/reads.js';
import { normalize } from './allowlist.js';

/** How many times faster than real time the clock runs: a 3 s poll takes 150 ms. */
const SPEED = 20;

/** Scales `now` and `sleep` alike, so polls and read deadlines keep their proportions. */
export const fastClock = (): Clock => ({
  now: () => performance.now() * SPEED,
  sleep: (ms, signal) =>
    new Promise((resolve, reject) => {
      if (signal.aborted) return reject(signal.reason);
      const onAbort = (): void => {
        clearTimeout(timer);
        reject(signal.reason);
      };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms / SPEED);
      signal.addEventListener('abort', onAbort, { once: true });
    }),
});

type Present = (outcome: ReviewRunOutcome) => unknown;

const runWith = runAgentOnPull as unknown as (
  ports: ReviewRunPorts,
  request: ReviewRunRequest,
  signal: AbortSignal,
  report: (progress: ReviewRunProgress) => void,
  present?: Present,
) => Promise<unknown>;

/** The use case with its ports bound, as composition binds it: the last argument goes through. */
const bind = (ports: ReviewRunPorts): ReviewRun =>
  ((request: ReviewRunRequest, signal: AbortSignal, report: (p: ReviewRunProgress) => void, present?: Present) =>
    present
      ? runWith(ports, request, signal, report, present)
      : runWith(ports, request, signal, report)) as unknown as ReviewRun;

/**
 * A server with this tool only. The ports, and with them the cache and the run
 * ledger, outlive each instance. `over` replaces ports or the wait of 100 s. `prepare` sees each
 * instance before the tool is registered on it. With `findings` the server also
 * has `get_findings`, over the same ports, cache and ledger.
 */
export function runAgentServer(
  apiUrl: string,
  over: Partial<ReviewRunPorts> = {},
  prepare: (server: McpServer) => void = () => {},
  { findings = false }: { findings?: boolean } = {},
): () => McpServer {
  const api = new DevDigestApi(apiUrl);
  const ports: ReviewRunPorts = {
    agents: { listAgents: (signal) => api.listAgents(signal) },
    repositories: { listRepos: (signal) => api.listRepos(signal) },
    pulls: {
      listPulls: (repoId, signal) => api.listPulls(repoId, signal),
      getPull: (pullId, signal) => api.getPull(pullId, signal),
    },
    history: {
      listRuns: (pullId, signal) => api.listRuns(pullId, signal),
      listReviews: (pullId, signal) => api.listReviews(pullId, signal),
    },
    starter: { startReview: (pullId, agentId) => api.startReview(pullId, agentId) },
    pullIds: new Map(),
    ledger: createRunLedger(),
    clock: fastClock(),
    waitSeconds: 100,
    ...over,
  };
  return () => {
    const server = new McpServer({ name: 'devdigest-mcp', version: '0.1.0' });
    prepare(server);
    registerRunAgentOnPr(server, bind(ports));
    if (findings) {
      const { agents, repositories, pulls, history, pullIds, ledger, clock, waitSeconds } = ports;
      registerGetFindings(server, {
        agents,
        repositories,
        pulls: { listPulls: pulls.listPulls },
        history,
        pullIds,
        ledger,
        clock,
        waitSeconds,
      });
    }
    return server;
  };
}

/** The run that the first POST starts, and the one that a second call's POST starts. */
export const NEW_RUN = runUuid(100);
export const NEXT_RUN = runUuid(101);
/** An older run of the same agent, which looks more recent than the new one. */
export const OLD_RUN = runUuid(7);
/** Differs from the head in the pull request list, so its source shows. */
export const HEAD_SHA = 'feedface00112233445566778899aabbccddeeff';
export const NEW_PULL_ID = 'bbbbbbbb-0099-4bbb-8bbb-bbbbbbbbbbbb';

export const GET_AGENTS = 'GET /agents';
export const GET_REPOS = 'GET /repos';
export const GET_PULLS = `GET /repos/${REPO_ID}/pulls`;
export const getPullOf = (pullId = PULL_ID) => `GET /pulls/${pullId}`;
export const getRunsOf = (pullId = PULL_ID) => `GET /pulls/${pullId}/runs`;
export const getReviewsOf = (pullId = PULL_ID) => `GET /pulls/${pullId}/reviews`;
export const postReviewOf = (pullId = PULL_ID) => `POST /pulls/${pullId}/review`;

export const json = (value: (path: string) => { status?: number; body: unknown }): Scripted => ({
  handler: (req, res) => {
    const { status = 200, body } = value(req.url ?? '');
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  },
});

export interface RunScript {
  readonly agents?: readonly unknown[];
  /** The reviews of the pull request. By default one of the new run among decoys. */
  readonly reviews?: readonly unknown[];
  /** Fields of the new run once it is done. */
  readonly run?: Record<string, unknown>;
}

/** The review of the run `runId`, with one finding of each severity and a dismissed one. */
export const newReview = (runId = NEW_RUN, over: Record<string, unknown> = {}) =>
  reviewRow({
    run_id: runId,
    summary: 'SUMMARY-of-the-new-run',
    created_at: '2026-12-01T10:00:00.000Z',
    findings: [
      findingRow({
        severity: 'SUGGESTION', category: 'style', title: 'Rename it', file: 'src/a.ts', start_line: 3,
        end_line: 3, rationale: 'WHY-suggestion', suggestion: null,
      }),
      findingRow({ severity: 'WARNING', title: 'DISMISSED-title', dismissed_at: '2026-12-01T11:00:00.000Z' }),
      findingRow({ rationale: 'WHY-critical', suggestion: 'FIX-critical' }),
    ],
    ...over,
  });

const decoy = (title: string) => [findingRow({ title })];

/** Newer reviews that are not the answer: another run of the agent, and another kind of this run. */
export const reviewsWithDecoys = (runId = NEW_RUN): unknown[] => [
  reviewRow({
    run_id: OLD_RUN, summary: 'Old run.', created_at: '2026-12-03T00:00:00.000Z', verdict: 'approve',
    score: 99, findings: decoy('DECOY-other-run'),
  }),
  reviewRow({
    run_id: runId, kind: 'summary', summary: 'Other kind.', created_at: '2026-12-04T00:00:00.000Z',
    verdict: 'comment', score: 1, findings: decoy('DECOY-other-kind'),
  }),
  newReview(runId),
];

/**
 * A fake API on which a POST starts a run. Before the first POST the pull request
 * has only an old finished run. After a POST, the first read of the runs shows
 * the new run as running and the next ones show it as done.
 */
export function runFake({ agents = apiAgents, reviews, run = {} }: RunScript = {}): FakeApi {
  const started: string[] = [];
  let reads = 0;
  const oldRun = runRow({ run_id: OLD_RUN, ran_at: '2026-12-03T00:00:00.000Z', score: 99, blockers: 9 });
  return new FakeApi()
    .on('GET /agents', { json: agents })
    .on('GET /repos', { json: REPOS })
    .on('GET /repos/:id/pulls', { json: PULLS })
    .on('GET /pulls/:id', { json: { ...apiPullDetail, head_sha: HEAD_SHA } })
    .on(
      'POST /pulls/:id/review',
      json(() => {
        const runId = [NEW_RUN, NEXT_RUN][started.length] ?? runUuid(102);
        started.push(runId);
        reads = 0;
        const row = { run_id: runId, agent_id: SECURITY_ID, agent_name: securityReviewer.name };
        return { body: { pr_id: PULL_ID, runs: [row], reviews: [] } };
      }),
    )
    .on(
      'GET /pulls/:id/runs',
      json(() => {
        const current = started.at(-1);
        if (current === undefined) return { body: [oldRun] };
        const done = ++reads > 1;
        const row = runRow({
          run_id: current,
          status: done ? 'done' : 'running',
          // Neither is the review's score, nor the number of its CRITICAL findings.
          score: done ? 12 : null,
          blockers: done ? 2 : null,
          ...(done ? run : {}),
        });
        return { body: [oldRun, row] };
      }),
    )
    .on(
      'GET /pulls/:id/reviews',
      json(() => ({ body: reviews ?? [...reviewsWithDecoys(), newReview(NEXT_RUN)] })),
    );
}

/** The `run_agent_on_pr` row of plan section 3. */
const ALLOWED = [
  'GET /agents',
  'GET /repos',
  'GET /repos/:id/pulls',
  'GET /pulls/:id',
  'GET /pulls/:id/runs',
  'GET /pulls/:id/reviews',
  'POST /pulls/:id/review',
];

/**
 * What every request of the tool must be: a route of its row, with no query or
 * credentials, and no body except the agent id of a POST.
 */
export function expectAllowedRequests(requests: readonly RecordedRequest[], agentId: string = SECURITY_ID): void {
  for (const request of requests) {
    const route = normalize(request);
    expect(ALLOWED, 'a route outside the allowlist').toContain(route);
    expect(request.path, route).not.toContain('?');
    for (const header of ['origin', 'authorization', 'cookie']) expect(request.headers, route).not.toHaveProperty(header);
    if (request.method === 'POST') {
      expect(request.body, route).toBe(JSON.stringify({ agentId }));
      expect(request.headers['content-type'], route).toBe('application/json');
    } else {
      expect(request.body, route).toBe('');
    }
  }
}

export const postsOf = (requests: readonly string[]): string[] => requests.filter((r) => r.startsWith('POST '));
