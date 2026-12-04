/**
 * What `run_agent_on_pr` sends, in which order, and what it refuses, in both
 * protocol eras. Expected values come from plan sections 3, 4.2 and 6 and
 * criteria C3, C11, C12 and C19.
 */
import { format } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { FakeApi, Scripted } from '../fake-api.js';
import { DISABLED_ID, SECURITY_ID, securityReviewer } from '../fixtures/agents.js';
import { ARGS, PULLS, requestsOf } from '../fixtures/history.js';
import { apiPullDetail, PULL_ID, READ_CANARY } from '../fixtures/reads.js';
import { AGENT_NOT_FOUND } from '../support/failure-texts.js';
import { call, closeSessions, connect, ERAS, getTool, singleText, type Era, type ToolResult } from '../support/protocol.js';
import { expectNoTrace, payloadOf } from '../support/results.js';
import {
  expectAllowedRequests,
  GET_AGENTS,
  GET_PULLS,
  GET_REPOS,
  getPullOf,
  getReviewsOf,
  getRunsOf,
  HEAD_SHA,
  json,
  NEW_PULL_ID,
  NEW_RUN,
  NEXT_RUN,
  postReviewOf,
  postsOf,
  runAgentServer,
  runFake,
  type RunScript,
  withoutEarlyRunReads,
} from '../support/run-agent.js';
import { SECRETS, type Secret } from '../support/secrets.js';

const INVALID_REPO =
  'The repo value is not a repository name. Take owner/name from git remote -v in the project, then call the tool again.';
const REPO_NOT_FOUND =
  'This repository is not in DevDigest. Add it in DevDigest Studio, then call the tool again. Known repositories: acme/web, acme/payments-api.';
const PULL_NOT_FOUND =
  'DevDigest does not have this pull request. Find its number with gh pr list --repo owner/name. If the number is right, check the GitHub token in DevDigest Studio. Only the 50 most recently updated or already imported pull requests are visible.';
const AGENT_DISABLED =
  'This agent is disabled. Enable it in DevDigest Studio, or call list_agents and pass the id of an enabled agent.';
const RATE_LIMITED =
  'DevDigest is limiting requests. This call did not start a run. Wait 17 seconds, then call the tool again.';
const START_UNKNOWN =
  'The run may have started, but DevDigest did not confirm it. Call get_findings to check. Do not call run_agent_on_pr again before that, because it could start another paid run.';

const UNKNOWN_AGENT = '99999999-9999-4999-8999-999999999999';
const RUN_ARGS = { ...ARGS, agent: SECURITY_ID } as const;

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

async function newFake(script: RunScript = {}): Promise<FakeApi> {
  const fake = runFake(script);
  fakes.push(await fake.start());
  return fake;
}

/** One server factory, so that calls share the process state. `run` gives the requests of one call. */
function caller(era: Era, fake: FakeApi) {
  const factory = runAgentServer(fake.url);
  return async (args: Record<string, unknown> = {}) => {
    const first = fake.requests.length;
    const result = await call(await connect(era, factory), 'run_agent_on_pr', { ...RUN_ARGS, ...args });
    return { result, requests: requestsOf(fake).slice(first) };
  };
}

async function ask(era: Era, args: Record<string, unknown> = {}, script: RunScript = {}) {
  const fake = await newFake(script);
  return { ...(await caller(era, fake)(args)), fake };
}

/** The text of a refusal, asserting what every refusal must be and must not carry. */
function refusal(result: ToolResult, ...secrets: readonly Secret[]): string {
  expect(result.isError, 'not a refusal').toBe(true);
  expect(result).not.toHaveProperty('structuredContent');
  const text = singleText(result);
  const everything = `${JSON.stringify(result)}\n${logged().join('\n')}`;
  expect(everything).not.toContain(READ_CANARY);
  expectNoTrace(everything, ...secrets);
  return text;
}

const FIRST_CALL = [
  GET_AGENTS,
  GET_REPOS,
  GET_PULLS,
  getPullOf(),
  postReviewOf(),
  getRunsOf(),
  getRunsOf(),
  getReviewsOf(),
];
const CACHED_CALL = FIRST_CALL.filter((request) => request !== GET_REPOS && request !== GET_PULLS);

describe.each(ERAS)('run_agent_on_pr requests over the %s protocol', (era) => {
  describe('an input outside the schema', () => {
    it.each([
      ['repo missing', { pr: 482, agent: SECURITY_ID }, 'repo'],
      ['pr missing', { repo: ARGS.repo, agent: SECURITY_ID }, 'pr'],
      ['agent missing', { ...ARGS }, 'agent'],
      ['repo of 201 characters', { ...RUN_ARGS, repo: 'x'.repeat(201) }, 'repo'],
      ['agent of 201 characters', { ...RUN_ARGS, agent: 'x'.repeat(201) }, 'agent'],
      ['pr 0', { ...RUN_ARGS, pr: 0 }, 'pr'],
      ['pr 1.5', { ...RUN_ARGS, pr: 1.5 }, 'pr'],
      ['pr as a string', { ...RUN_ARGS, pr: '482' }, 'pr'],
    ])('%s is a tool error naming the field, with no request', async (_name, args, field) => {
      const fake = await newFake();
      const session = await connect(era, runAgentServer(fake.url));
      // The error for an unknown tool would also contain "agent" and "pr".
      await getTool(session, 'run_agent_on_pr');
      const result = await call(session, 'run_agent_on_pr', args);
      expect(refusal(result)).toMatch(new RegExp(`\\b${field}\\b`));
      expect(requestsOf(fake)).toEqual([]);
    });
  });

  describe('a value of a wrong format, refused before any request', () => {
    it.each([
      ['an empty repo', { repo: '' }, INVALID_REPO],
      ['a repo without a slash', { repo: 'payments-api' }, INVALID_REPO],
      ['a repo with a leading space', { repo: ' acme/payments-api' }, INVALID_REPO],
      ['an empty agent', { agent: '' }, AGENT_NOT_FOUND],
      ['an agent name instead of an id', { agent: 'Security Reviewer' }, AGENT_NOT_FOUND],
      ['an agent id with a further segment', { agent: `${SECURITY_ID}/runs` }, AGENT_NOT_FOUND],
      ['an agent id with a trailing newline', { agent: `${SECURITY_ID}\n` }, AGENT_NOT_FOUND],
    ])('%s', async (_name, args, text) => {
      const { result, requests } = await ask(era, args);
      expect(refusal(result)).toBe(text);
      expect(requests).toEqual([]);
      expect(logged()).toEqual([]);
    });

    it.each([
      ['repo', INVALID_REPO],
      ['agent', AGENT_NOT_FOUND],
    ])('does not repeat a secret given as %s', async (field, text) => {
      const { result, requests } = await ask(era, { [field]: SECRETS.github.text });
      expect(refusal(result, SECRETS.github)).toBe(text);
      expect(requests).toEqual([]);
      expect(logged()).toEqual([]);
    });
  });

  describe('a precondition that fails, with no POST', () => {
    it.each<[string, Record<string, unknown>, string, string[]]>([
      ['an agent that is not listed', { agent: UNKNOWN_AGENT }, AGENT_NOT_FOUND, [GET_AGENTS]],
      ['an unknown agent before the repository', { agent: UNKNOWN_AGENT, repo: 'acme/unknown' }, AGENT_NOT_FOUND, [GET_AGENTS]],
      ['a disabled agent', { agent: DISABLED_ID }, AGENT_DISABLED, [GET_AGENTS]],
      ['a repository that DevDigest does not have', { repo: 'acme/unknown' }, REPO_NOT_FOUND, [GET_AGENTS, GET_REPOS]],
      ['a pull request that is not in the list', { pr: 4 }, PULL_NOT_FOUND, [GET_AGENTS, GET_REPOS, GET_PULLS]],
    ])('refuses %s', async (_name, args, text, expected) => {
      const { result, requests, fake } = await ask(era, args);
      expect(refusal(result)).toBe(text);
      expect(requests).toEqual(expected);
      expectAllowedRequests(fake.requests);
    });
  });

  describe('a run from start to end', () => {
    it('reads the agents and the pull request, sends one POST, then polls and reads the reviews', async () => {
      const { result, requests, fake } = await ask(era);
      expect(payloadOf(result)).toMatchObject({ status: 'done', run_id: NEW_RUN, requested_head_sha: HEAD_SHA });
      expect(withoutEarlyRunReads(requests)).toEqual(FIRST_CALL);
      expectAllowedRequests(fake.requests);
    });

    it('sends the agent id as the API lists it, whatever the case it was asked in', async () => {
      const listed = 'AbCdEf12-3456-4abc-8def-ABCDEFabcdef';
      const agents = [{ ...securityReviewer, id: listed }];
      const { result, requests, fake } = await ask(era, { agent: listed.toLowerCase() }, { agents });
      payloadOf(result);
      expect(postsOf(requests)).toEqual([postReviewOf()]);
      expectAllowedRequests(fake.requests, listed);
    });

    it('with a cached id reads neither repositories nor the pull list, but still the pull request', async () => {
      const fake = await newFake();
      const run = caller(era, fake);
      const first = await run();
      expect(payloadOf(first.result)).toMatchObject({ run_id: NEW_RUN });
      const second = await run();
      expect(payloadOf(second.result)).toMatchObject({ run_id: NEXT_RUN, reuse: 'none' });
      expect(withoutEarlyRunReads(second.requests)).toEqual(CACHED_CALL);
      expectAllowedRequests(fake.requests);
    });

    it('resolves a cached id that is gone once more, and sends one POST', async () => {
      const fake = await newFake();
      const run = caller(era, fake);
      payloadOf((await run()).result);
      const moved = PULLS.map((pull) => (pull.id === PULL_ID ? { ...pull, id: NEW_PULL_ID } : pull));
      fake.on('GET /repos/:id/pulls', { json: moved }).on(
        'GET /pulls/:id',
        json((path) =>
          path === `/pulls/${PULL_ID}`
            ? { status: 404, body: { error: { code: 'not_found', message: 'Pull request not found' } } }
            : { body: { ...apiPullDetail, id: NEW_PULL_ID, head_sha: HEAD_SHA } },
        ),
      );
      const second = await run();
      expect(payloadOf(second.result)).toMatchObject({ run_id: NEXT_RUN, requested_head_sha: HEAD_SHA });
      expect(withoutEarlyRunReads(second.requests)).toEqual([
        GET_AGENTS,
        getPullOf(),
        GET_REPOS,
        GET_PULLS,
        getPullOf(NEW_PULL_ID),
        postReviewOf(NEW_PULL_ID),
        getRunsOf(NEW_PULL_ID),
        getRunsOf(NEW_PULL_ID),
        getReviewsOf(NEW_PULL_ID),
      ]);
      expectAllowedRequests(fake.requests);
    });
  });

  describe('a POST that fails', () => {
    const failing = (status: number, headers?: Record<string, string>): Scripted => ({
      status,
      ...(headers && { headers }),
      json: { error: { code: 'error', message: `${READ_CANARY} ${SECRETS.url.text}` } },
    });
    const FAILURES: [string, Scripted, string][] = [
      ['404', failing(404), PULL_NOT_FOUND],
      ['429', failing(429, { 'retry-after': '17' }), RATE_LIMITED],
      ['500', failing(500), START_UNKNOWN],
      ['an unreadable 200', { body: `{"runs":[${READ_CANARY}` }, START_UNKNOWN],
    ];

    it.each(FAILURES)('with %s is sent once, with no polling', async (_name, scripted, text) => {
      const fake = (await newFake()).on('POST /pulls/:id/review', scripted);
      const { result, requests } = await caller(era, fake)();
      expect(refusal(result, SECRETS.url)).toBe(text);
      expect(withoutEarlyRunReads(requests)).toEqual(FIRST_CALL.slice(0, 5));
      expect(requests.at(-1)).toBe(postReviewOf());
      expectAllowedRequests(fake.requests);
    });

    // The cached id is the case in which a retry of the resolution could send a second POST.
    it.each(FAILURES)('with %s and a cached id is not sent a second time', async (_name, scripted, text) => {
      const fake = await newFake();
      const run = caller(era, fake);
      payloadOf((await run()).result);
      fake.on('POST /pulls/:id/review', scripted);
      const { result, requests } = await run();
      expect(refusal(result, SECRETS.url)).toBe(text);
      expect(withoutEarlyRunReads(requests)).toEqual([GET_AGENTS, getPullOf(), postReviewOf()]);
      expect(requests.at(-1)).toBe(postReviewOf());
      expectAllowedRequests(fake.requests);
    });
  });
});
