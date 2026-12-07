/**
 * What `get_findings` refuses, and when it sends nothing. Expected values come
 * from plan sections 4.3 and 6 (E1-E9, E15) and criteria C11, C12, C19 and C20.
 */
import { format } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { createServerFactory } from '../../src/composition.js';
import type { FakeApi, Scripted } from '../fake-api.js';
import { DISABLED_ID, SECURITY_ID } from '../fixtures/agents.js';
import {
  ARGS,
  historyFake,
  READ_AGENTS,
  READ_PULLS,
  READ_REPOS,
  READS,
  requestsOf,
  reviewRow,
  runRow,
  type History,
} from '../fixtures/history.js';
import { apiRepos, READ_CANARY, RUN_ID } from '../fixtures/reads.js';
import { AGENT_NOT_FOUND, REPO_AMBIGUOUS } from '../support/failure-texts.js';
import { call, closeSessions, connect, ERAS, singleText, type Era, type ToolResult } from '../support/protocol.js';
import { expectNoTrace } from '../support/results.js';
import { SECRETS, type Secret } from '../support/secrets.js';

const INVALID_REPO =
  'The repo value is not a repository name. Take owner/name from git remote -v in the project, then call the tool again.';
const REPO_NOT_FOUND = 'This repository is not in DevDigest. Add it in DevDigest Studio, then call the tool again.';
const PULL_NOT_FOUND =
  'DevDigest does not have this pull request. Find its number with gh pr list --repo owner/name. If the number is right, check the GitHub token in DevDigest Studio. Only the 50 most recently updated or already imported pull requests are visible.';
const RUN_NOT_IN_PULL = 'This run_id does not belong to the pull request. Call get_findings without run_id.';
const NO_AGENT_REVIEW =
  'This agent has no review and no active run on this pull request. Call get_findings without agent to see reviews of other agents. To review it with this agent, call run_agent_on_pr. Each run costs money.';
const NO_REVIEW =
  'This pull request has no review and no active run. To review it, call list_agents and then run_agent_on_pr. Each run costs money.';
const SERVER_ERROR =
  'DevDigest failed with a server error. Its database may lack migrations or seed data: run pnpm db:migrate and pnpm db:seed in server/ of the DevDigest checkout, then call the tool again. If it still fails, check the DevDigest API log.';
const INCOMPATIBLE =
  'The API returned a response this server does not understand. Another service may be using its address, or the versions do not match. Check DEVDIGEST_API_URL and rebuild mcp/ in the DevDigest checkout, then call the tool again.';
const RATE_LIMITED =
  'DevDigest is limiting requests. This call did not start a run. Wait 17 seconds, then call the tool again.';

const API_CANARY = 'CANARY-api-error-body';
const UNKNOWN_AGENT = '99999999-9999-4999-8999-999999999999';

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

async function newFake(history: History = {}): Promise<FakeApi> {
  const fake = historyFake(history);
  fakes.push(await fake.start());
  return fake;
}

async function askFake(era: Era, fake: FakeApi, args: Record<string, unknown>) {
  const session = await connect(era, createServerFactory({ apiUrl: fake.url }));
  return call(session, 'get_findings', args);
}

/** A call with `args` over the valid ones, and the requests it sent. */
async function ask(era: Era, args: Record<string, unknown>, history: History = {}) {
  const fake = await newFake(history);
  const result = await askFake(era, fake, { ...ARGS, ...args });
  return { result, requests: requestsOf(fake) };
}

/** The text of a refusal, asserting what every refusal must be and must not carry. */
function refusal(result: ToolResult, ...secrets: readonly Secret[]): string {
  expect(result.isError, 'not a refusal').toBe(true);
  expect(result).not.toHaveProperty('structuredContent');
  const text = singleText(result);
  const everything = `${JSON.stringify(result)}\n${logged().join('\n')}`;
  expect(everything).not.toContain(API_CANARY);
  expect(everything).not.toContain(READ_CANARY);
  expectNoTrace(everything, ...secrets);
  return text;
}

describe.each(ERAS)('get_findings refusing over the %s protocol', (era) => {
  describe('an input outside the schema', () => {
    it.each([
      ['repo missing', { pr: 482 }, 'repo'],
      ['repo of 201 characters', { ...ARGS, repo: 'x'.repeat(201) }, 'repo'],
      ['pr missing', { repo: ARGS.repo }, 'pr'],
      ['pr 0', { ...ARGS, pr: 0 }, 'pr'],
      ['pr 1.5', { ...ARGS, pr: 1.5 }, 'pr'],
      ['pr as a string', { ...ARGS, pr: '482' }, 'pr'],
      ['agent of 201 characters', { ...ARGS, agent: 'x'.repeat(201) }, 'agent'],
      ['run_id of 201 characters', { ...ARGS, run_id: 'x'.repeat(201) }, 'run_id'],
    ])('%s is a tool error naming the field, with no request', async (_name, args, field) => {
      const fake = await newFake();
      const result = await askFake(era, fake, args);
      expect(refusal(result)).toContain(field);
      expect(requestsOf(fake)).toEqual([]);
    });
  });

  describe('a value of a wrong format, refused before any request', () => {
    it.each([
      ['an empty repo', { repo: '' }, INVALID_REPO],
      ['a repo without a slash', { repo: 'payments-api', agent: SECURITY_ID }, INVALID_REPO],
      ['a repo with a leading space', { repo: ' acme/payments-api' }, INVALID_REPO],
      ['an empty run_id', { run_id: '' }, RUN_NOT_IN_PULL],
      ['a run_id that is a word', { run_id: 'latest', agent: SECURITY_ID }, RUN_NOT_IN_PULL],
      ['a run_id with a trailing newline', { run_id: `${RUN_ID}\n` }, RUN_NOT_IN_PULL],
      ['a run_id behind a traversal', { run_id: `../${RUN_ID}` }, RUN_NOT_IN_PULL],
      ['an empty agent', { agent: '' }, AGENT_NOT_FOUND],
      ['an agent name instead of an id', { agent: 'Security Reviewer' }, AGENT_NOT_FOUND],
      ['an agent id with a further segment', { agent: `${SECURITY_ID}/runs` }, AGENT_NOT_FOUND],
    ])('%s', async (_name, args, text) => {
      const { result, requests } = await ask(era, args);
      expect(refusal(result)).toBe(text);
      expect(requests).toEqual([]);
      expect(logged()).toEqual([]);
    });

    it.each([
      ['repo', INVALID_REPO],
      ['agent', AGENT_NOT_FOUND],
      ['run_id', RUN_NOT_IN_PULL],
    ])('does not repeat a secret given as %s', async (field, text) => {
      const { result, requests } = await ask(era, { [field]: SECRETS.github.text });
      expect(refusal(result, SECRETS.github)).toBe(text);
      expect(requests).toEqual([]);
      expect(logged()).toEqual([]);
    });
  });

  describe('an agent, repository or pull request that DevDigest does not have', () => {
    it('checks the agent before the repository is looked for', async () => {
      const { result, requests } = await ask(era, { repo: 'acme/unknown', agent: UNKNOWN_AGENT });
      expect(refusal(result)).toBe(AGENT_NOT_FOUND);
      expect(requests).toEqual([READ_AGENTS]);
    });

    it('names the known repositories', async () => {
      const { result, requests } = await ask(era, { repo: 'acme/unknown' });
      expect(refusal(result)).toBe(`${REPO_NOT_FOUND} Known repositories: acme/web, acme/payments-api.`);
      expect(requests).toEqual([READ_REPOS]);
    });

    it('refuses a name that two repositories match', async () => {
      const fake = (await newFake()).on('GET /repos', {
        json: [...apiRepos, { ...apiRepos[0]!, id: 'aaaaaaaa-0009-4aaa-8aaa-aaaaaaaaaaaa', owner: 'Acme' }],
      });
      const result = await askFake(era, fake, { ...ARGS });
      expect(refusal(result)).toBe(REPO_AMBIGUOUS);
      expect(requestsOf(fake)).toEqual([READ_REPOS]);
    });

    it('refuses a pull request number that is not in the list', async () => {
      const { result, requests } = await ask(era, { pr: 4 });
      expect(refusal(result)).toBe(PULL_NOT_FOUND);
      expect(requests).toEqual([READ_REPOS, READ_PULLS]);
    });
  });

  describe('a pull request with nothing to show', () => {
    const summaryOnly = reviewRow({ kind: 'summary' });
    it.each<[string, History, Record<string, unknown>]>([
      ['no runs and no reviews', { runs: [], reviews: [] }, {}],
      ['a review of another kind only', { runs: [], reviews: [summaryOnly] }, {}],
      [
        'a finished run without a review',
        { runs: [runRow({ status: 'done' })], reviews: [] },
        {},
      ],
      ['reviews of other agents only', {}, { agent: DISABLED_ID }],
    ])('with %s says how to get a review', async (_name, history, args) => {
      const { result, requests } = await ask(era, args, history);
      expect(refusal(result)).toBe('agent' in args ? NO_AGENT_REVIEW : NO_REVIEW);
      expect(requests).toEqual('agent' in args ? [READ_AGENTS, ...READS] : READS);
      expect(logged()).toEqual([]);
    });
  });

  describe('an API that fails', () => {
    const leak = `${API_CANARY} ${SECRETS.url.text}`;
    const failing = (status: number, headers?: Record<string, string>): Scripted => ({
      status,
      ...(headers && { headers }),
      json: { error: { code: 'error', message: `${leak} relation "reviews" does not exist`, stack: `${leak} at db.ts:1` } },
    });
    const ALL = [READ_AGENTS, ...READS];
    const statusLine = (status: number) => `devdigest-mcp: the API answered with HTTP status ${status}`;

    /** The failing route, how many reads precede it and what a 404 on it means. */
    const ROUTES: [route: string, sent: number, on404: string][] = [
      ['GET /agents', 1, INCOMPATIBLE],
      ['GET /repos', 2, INCOMPATIBLE],
      ['GET /repos/:id/pulls', 3, REPO_NOT_FOUND],
      ['GET /pulls/:id/runs', 4, PULL_NOT_FOUND],
      // The runs of a pull request that does not exist answer 200 [], the reviews 404.
      ['GET /pulls/:id/reviews', 5, PULL_NOT_FOUND],
    ];
    const CASES = ROUTES.flatMap(([route, sent, on404]) => [
      { route, sent, status: 500, text: SERVER_ERROR },
      { route, sent, status: 404, text: on404 },
    ]);

    it.each(CASES)('with $status on $route gives the fixed text only', async ({ route, sent, status, text }) => {
      const fake = (await newFake({ runs: [] })).on(route, failing(status));
      const result = await askFake(era, fake, { ...ARGS, agent: SECURITY_ID });
      expect(refusal(result, SECRETS.url)).toBe(text);
      expect(requestsOf(fake)).toEqual(ALL.slice(0, sent));
      expect(logged()).toEqual([statusLine(status)]);
    });

    it.each<[string, Scripted, string, string[]]>([
      ['429', failing(429, { 'retry-after': '17' }), RATE_LIMITED, [statusLine(429)]],
      ['broken JSON', { body: `[{"id":"${leak}`, headers: { 'content-type': 'application/json' } }, INCOMPATIBLE, []],
      ['a wrong shape', { json: [{ run_id: 'not-an-id', status: leak }] }, INCOMPATIBLE, []],
    ])('with %s on the runs gives the fixed text only', async (_name, scripted, text, lines) => {
      const fake = (await newFake()).on('GET /pulls/:id/runs', scripted);
      const result = await askFake(era, fake, { ...ARGS });
      expect(refusal(result, SECRETS.url)).toBe(text);
      expect(logged()).toEqual(lines);
    });
  });
});
