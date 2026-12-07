/**
 * Cells of the refusal table that the other protocol tests leave open: every
 * refusal reaches a real client as an error with text only, with its next step
 * and nothing of the API's error, within the allowlist of the tool. Expected
 * values come from plan sections 3, 4.3 and 6 (E1-E5, E11-E14, E13a, E16, E18,
 * E19) and criteria C11, C12 and C19.
 */
import { format } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { createServerFactory } from '../../src/composition.js';
import { FakeApi, type Scripted } from '../fake-api.js';
import { DISABLED_ID, SECURITY_ID } from '../fixtures/agents.js';
import {
  ARGS,
  historyFake,
  READ_AGENTS,
  READ_PULLS,
  READ_REPOS,
  READ_REVIEWS,
  READ_RUNS,
  READS,
  REPOS,
  requestsOf,
  reviewRow,
  runRow,
  runUuid,
  type History,
} from '../fixtures/history.js';
import { apiConventions, REPO_ID, RUN_ID } from '../fixtures/reads.js';
import { violations } from '../support/allowlist.js';
import { PREPARATION_READ, RUN_OF_OTHER_AGENT } from '../support/failure-texts.js';
import { call, closeSessions, connect, ERAS, singleText, type Era, type ToolResult } from '../support/protocol.js';
import { GET_AGENTS, GET_PULLS, GET_REPOS, getPullOf, getRunsOf, runFake } from '../support/run-agent.js';

const UNAVAILABLE =
  'DevDigest is not reachable. No run was started. Start it with ./scripts/dev.sh in the DevDigest checkout, then call the tool again.';
const SERVER_ERROR =
  'DevDigest failed with a server error. Its database may lack migrations or seed data: run pnpm db:migrate and pnpm db:seed in server/ of the DevDigest checkout, then call the tool again. If it still fails, check the DevDigest API log.';
const INCOMPATIBLE =
  'The API returned a response this server does not understand. Another service may be using its address, or the versions do not match. Check DEVDIGEST_API_URL and rebuild mcp/ in the DevDigest checkout, then call the tool again.';
const FORBIDDEN =
  'DevDigest refused the host or origin of the request. Set DEVDIGEST_API_URL to http://127.0.0.1:<port> with the port of the DevDigest API, restart this MCP server, then call the tool again.';
const RATE_LIMITED =
  'DevDigest is limiting requests. This call did not start a run. Wait 17 seconds, then call the tool again.';
const INTERNAL =
  'The call failed because of an internal error. Ask the user to check the DevDigest API log and the stderr log of this MCP server before calling the tool again.';
const RUN_NOT_IN_PULL = 'This run_id does not belong to the pull request. Call get_findings without run_id.';
const RUN_FAILED =
  'The review run failed. Open DevDigest Studio for the details. Do not start it again automatically, because a new run costs money.';
const RUN_CANCELLED = 'The review run was cancelled. Ask the user before you start a new run.';
const REVIEW_DELETED =
  'The run finished, but its review was deleted from DevDigest. Tell the user, and ask before you start a new run, because it costs money.';
const STATUS_UNKNOWN = `The status of the review run is unknown. If DevDigest is not running, start it with ./scripts/dev.sh. Then call get_findings with run_id ${RUN_ID}.`;

/** What an API error can carry and a refusal must not: message, SQL, stack and prompt. */
const CANARIES = {
  message: 'CANARY-message relation does not exist',
  sql: 'SELECT secret FROM CANARY_sql',
  stack: 'at CANARY_stack (db.ts:1:1)',
  prompt: 'CANARY-system-prompt You are a reviewer',
};
const ALL_CANARIES = Object.values(CANARIES).join(' ');

const statusLine = (status: number) => `devdigest-mcp: the API answered with HTTP status ${status}`;
const INTERNAL_LINE = 'devdigest-mcp: internal error (Failure)';

const failing = (status: number, headers?: Record<string, string>): Scripted => ({
  status,
  ...(headers && { headers }),
  json: {
    error: {
      code: 'CANARY-code',
      message: CANARIES.message,
      stack: CANARIES.stack,
      details: { sql: CANARIES.sql, prompt: CANARIES.prompt },
    },
  },
});

interface Failing {
  readonly name: string;
  readonly scripted: Scripted;
  readonly text: string;
  /** Exactly what stderr holds afterwards. */
  readonly stderr: readonly string[];
}

const E2: Failing = { name: 'E2: 500', scripted: failing(500), text: SERVER_ERROR, stderr: [statusLine(500)] };
const E3_HTML: Failing = {
  name: 'E3: an HTML page',
  scripted: { body: `<html><pre>${ALL_CANARIES}</pre></html>`, headers: { 'content-type': 'text/html' } },
  text: INCOMPATIBLE,
  stderr: [],
};
const E3_BROKEN: Failing = {
  name: 'E3: broken JSON',
  scripted: { body: `[{"id":"${ALL_CANARIES}`, headers: { 'content-type': 'application/json' } },
  text: INCOMPATIBLE,
  stderr: [],
};
const E3_SHAPE: Failing = {
  name: 'E3: JSON of an unexpected shape',
  scripted: { json: [{ id: 'not-an-id', ...CANARIES }] },
  text: INCOMPATIBLE,
  stderr: [],
};
const E4: Failing = { name: 'E4: 403', scripted: failing(403), text: FORBIDDEN, stderr: [statusLine(403)] };
const E5: Failing = {
  name: 'E5: 429',
  scripted: failing(429, { 'retry-after': '17' }),
  text: RATE_LIMITED,
  stderr: [statusLine(429)],
};
const E19: Failing = {
  name: 'E19: 400',
  scripted: failing(400),
  text: INTERNAL,
  stderr: [statusLine(400), INTERNAL_LINE],
};

let log: MockInstance<typeof console.error>;
const fakes: FakeApi[] = [];
beforeEach(() => {
  log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await closeSessions();
  await Promise.all(fakes.splice(0).map((f) => f.close()));
});
const logged = () => log.mock.calls.map((args) => format(...args));

async function started(fake: FakeApi): Promise<FakeApi> {
  fakes.push(await fake.start());
  return fake;
}

async function ask(era: Era, apiUrl: string, tool: string, args: object, waitSeconds?: number): Promise<ToolResult> {
  const session = await connect(era, createServerFactory({ apiUrl, waitSeconds }));
  return call(session, tool, { ...args });
}

/** An error with exactly this text and nothing else of the API, in the result or on stderr. */
function expectRefusal(result: ToolResult, text: string, stderr: readonly string[] = []): void {
  expect(result.isError, 'not a refusal').toBe(true);
  expect(result).not.toHaveProperty('structuredContent');
  expect(singleText(result)).toBe(text);
  expect(`${JSON.stringify(result)}\n${logged().join('\n')}`).not.toMatch(/CANARY/i);
  // The HTTP status belongs on stderr only.
  expect(singleText(result)).not.toMatch(/\b(400|403|429|500)\b/);
  expect(logged()).toEqual(stderr);
}

/** Each read in turn fails, so that it is the last request of the call. */
const cells = (reads: readonly (readonly [route: string, failures: readonly Failing[]])[], sent: readonly string[]) =>
  reads.flatMap(([route, failures], index) =>
    failures.map((failure) => ({ ...failure, route, requests: sent.slice(0, index + 1) })),
  );

describe.each(ERAS)('refusals of run_agent_on_pr before its POST over the %s protocol', (era) => {
  const TOOL = 'run_agent_on_pr';
  const RUN_ARGS = { ...ARGS, agent: SECURITY_ID };
  const SENT = [GET_AGENTS, GET_REPOS, GET_PULLS, getPullOf(), getRunsOf()];
  const NOT_RUNS = [E2, E3_HTML, E3_SHAPE, E4, E5, E19];
  // E2 on the runs is covered in run-agent-on-pr-join.test.ts.
  const CASES = cells(
    [
      ['GET /agents', NOT_RUNS],
      ['GET /repos', NOT_RUNS],
      ['GET /repos/:id/pulls', NOT_RUNS],
      ['GET /pulls/:id', NOT_RUNS],
      ['GET /pulls/:id/runs', [E3_HTML, E3_SHAPE, E4, E5, E19]],
    ],
    SENT,
  );

  it('E1: with the API down from the first read, says how to start it and that no run was started', async () => {
    const dead = await new FakeApi().start();
    await dead.close();
    const result = await ask(era, dead.url, TOOL, RUN_ARGS);
    expectRefusal(result, UNAVAILABLE);
    expect(singleText(result)).toContain('./scripts/dev.sh');
    expect(violations(TOOL, 1, dead.requests)).toEqual([]);
  });

  it.each(CASES)('$name on $route gives its fixed text, with no POST', async ({ route, scripted, text, stderr, requests }) => {
    const fake = (await started(runFake())).on(route, scripted);
    const result = await ask(era, fake.url, TOOL, RUN_ARGS);
    expectRefusal(result, text, stderr);
    expect(requestsOf(fake)).toEqual(requests);
    expect(fake.requests.filter((r) => r.method === 'POST'), 'a paid run').toEqual([]);
    expect(violations(TOOL, 1, fake.requests)).toEqual([]);
  });
});

describe.each(ERAS)('refusals of get_findings over the %s protocol', (era) => {
  const TOOL = 'get_findings';
  const WITH_AGENT = { ...ARGS, agent: SECURITY_ID };
  const SENT = [READ_AGENTS, ...READS];
  const COMMON = [E3_HTML, E3_BROKEN, E3_SHAPE, E4, E19];
  // Broken JSON and a wrong shape on the runs are covered in get-findings-refusals.test.ts.
  const CASES = cells(
    [
      ['GET /agents', COMMON],
      ['GET /repos', COMMON],
      ['GET /repos/:id/pulls', COMMON],
      ['GET /pulls/:id/runs', [E3_HTML, E4, E19]],
      ['GET /pulls/:id/reviews', COMMON],
    ],
    SENT,
  );

  it.each(CASES)('$name on $route gives its fixed text', async ({ route, scripted, text, stderr, requests }) => {
    const fake = (await started(historyFake())).on(route, scripted);
    const result = await ask(era, fake.url, TOOL, WITH_AGENT);
    expectRefusal(result, text, stderr);
    expect(requestsOf(fake)).toEqual(requests);
    expect(violations(TOOL, 1, fake.requests)).toEqual([]);
  });

  it.each([
    ['GET /agents', 1, WITH_AGENT],
    ['GET /repos', 1, ARGS],
    ['GET /repos/:id/pulls', 2, ARGS],
  ])('E16: %s answering after the preparation limit gives the read wording', async (route, sent, args) => {
    // A wait of 1 s gives the preparation 750 ms.
    const fake = (await started(historyFake())).on(route, { ...failing(500), delayMs: 5000 });
    const result = await ask(era, fake.url, TOOL, args, 1);
    expectRefusal(result, PREPARATION_READ);
    expect(singleText(result)).toContain('call get_findings again');
    expect(singleText(result)).not.toContain('No run was started');
    expect(singleText(result)).not.toContain('run_agent_on_pr');
    const order = 'agent' in args ? [READ_AGENTS, ...READS] : READS;
    expect(requestsOf(fake)).toEqual(order.slice(0, sent));
    expect(violations(TOOL, 1, fake.requests)).toEqual([]);
  });

  const run = (status: string, over: Record<string, unknown> = {}) =>
    runRow({ status, error: ALL_CANARIES, ...over });
  /** A review of another run, which none of these refusals may show. */
  const other = reviewRow({ run_id: runUuid(2), summary: ALL_CANARIES });

  interface RunCase {
    readonly name: string;
    readonly history: History;
    readonly args: Record<string, unknown>;
    readonly text: string;
    readonly requests: readonly string[];
    readonly waitSeconds?: number;
  }
  const BY_ID = { run_id: RUN_ID };
  const failed = { runs: [run('failed')], reviews: [] };
  const cancelled = { runs: [run('cancelled')], reviews: [] };
  const RUN_CASES: RunCase[] = [
    { name: 'E11: a failed run_id', history: failed, args: BY_ID, text: RUN_FAILED, requests: READS },
    { name: 'E11: a last run that failed', history: failed, args: {}, text: RUN_FAILED, requests: READS },
    { name: 'E12: a cancelled run_id', history: cancelled, args: BY_ID, text: RUN_CANCELLED, requests: READS },
    { name: 'E12: a last run that was cancelled', history: cancelled, args: {}, text: RUN_CANCELLED, requests: READS },
    {
      name: 'E13: a run_id of no run of the pull request',
      history: { runs: [run('done')], reviews: [other] },
      args: { run_id: runUuid(3) },
      text: RUN_NOT_IN_PULL,
      requests: READS,
    },
    {
      name: 'E13a: a run_id of another agent',
      history: { runs: [run('done')], reviews: [other] },
      args: { ...BY_ID, agent: DISABLED_ID },
      text: RUN_OF_OTHER_AGENT,
      requests: [READ_AGENTS, ...READS],
    },
    {
      name: 'E14: a finished run whose review is gone',
      history: { runs: [run('done')], reviews: [other] },
      args: BY_ID,
      text: REVIEW_DELETED,
      requests: [READ_REPOS, READ_PULLS, READ_RUNS, READ_REVIEWS],
    },
    {
      // The wait of 1 s ends before the first poll, which comes after 3 s.
      name: 'E18: a status unknown at the end of the wait',
      history: { runs: [run('queued')], reviews: [other] },
      args: BY_ID,
      text: STATUS_UNKNOWN,
      requests: READS,
      waitSeconds: 1,
    },
  ];

  it.each(RUN_CASES)('$name gives its fixed text', async ({ history, args, text, requests, waitSeconds }) => {
    const fake = await started(historyFake(history));
    const result = await ask(era, fake.url, TOOL, { ...ARGS, ...args }, waitSeconds);
    expectRefusal(result, text);
    expect(requestsOf(fake)).toEqual(requests);
    expect(violations(TOOL, 1, fake.requests)).toEqual([]);
  });
});

describe.each(ERAS)('refusals of get_conventions over the %s protocol', (era) => {
  const TOOL = 'get_conventions';
  const SENT = [READ_REPOS, `GET /repos/${REPO_ID}/conventions`];
  const CASES = cells(
    [
      ['GET /repos', [E4, E19]],
      ['GET /repos/:id/conventions', [E4, E19]],
    ],
    SENT,
  );

  it.each(CASES)('$name on $route gives its fixed text', async ({ route, scripted, text, stderr, requests }) => {
    const fake = (
      await started(
        new FakeApi().on('GET /repos', { json: REPOS }).on('GET /repos/:id/conventions', { json: apiConventions }),
      )
    ).on(route, scripted);
    const result = await ask(era, fake.url, TOOL, { repo: ARGS.repo });
    expectRefusal(result, text, stderr);
    expect(requestsOf(fake)).toEqual(requests);
    expect(violations(TOOL, 1, fake.requests)).toEqual([]);
  });
});
