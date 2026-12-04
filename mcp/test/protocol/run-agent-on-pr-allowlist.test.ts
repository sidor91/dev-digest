/**
 * Every request `run_agent_on_pr` may cause, on the composed server in both
 * protocol eras (criterion C19, plan T12): only its allowlisted routes, a body
 * only on the POST and only the agent id, and at most one POST per call,
 * whatever fails. The read tools are covered in allowlist.test.ts.
 */
import type { Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServerFactory } from '../../src/composition.js';
import type { FakeApi, Scripted } from '../fake-api.js';
import { DISABLED_ID, SECURITY_ID } from '../fixtures/agents.js';
import { ARGS, PULLS, requestsOf } from '../fixtures/history.js';
import { apiPullDetail, PULL_ID } from '../fixtures/reads.js';
import { normalize, violations } from '../support/allowlist.js';
import { liveRuns } from '../support/live-runs.js';
import { call, closeSessions, connect, ERAS, getTool, singleText, type Era } from '../support/protocol.js';
import { HEAD_SHA, json, NEW_PULL_ID } from '../support/run-agent.js';

const RUN_ARGS = { ...ARGS, agent: SECURITY_ID } as const;
const TOOL = 'run_agent_on_pr';
const POST = 'POST /pulls/:id/review';
const BEFORE_POST = ['GET /agents', 'GET /repos', 'GET /repos/:id/pulls', 'GET /pulls/:id', 'GET /pulls/:id/runs'];

const FAILURES: [string, Scripted][] = [
  ['403', { status: 403, json: {} }],
  ['404', { status: 404, json: {} }],
  ['429', { status: 429, json: {} }],
  ['500', { status: 500, json: {} }],
  ['HTML', { body: '<html>nope</html>', headers: { 'content-type': 'text/html' } }],
  ['a redirect', { status: 301, headers: { location: '/agents' } }],
];

const fakes: FakeApi[] = [];
beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await closeSessions();
  await Promise.all(fakes.splice(0).map((f) => f.close()));
});
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A fake whose runs stay running, so that a call ends with its wait of 2 s. */
async function live(options?: Parameters<typeof liveRuns>[0]) {
  const made = await liveRuns(options);
  fakes.push(made.fake);
  return made;
}

const serve = (fake: FakeApi) => createServerFactory({ apiUrl: fake.url, waitSeconds: 2 });
const routes = (fake: FakeApi, from = 0): string[] => fake.requests.slice(from).map(normalize);
const posts = (sent: readonly string[]): number => sent.filter((route) => route === POST).length;

async function ask(era: Era, factory: ReturnType<typeof serve>, args: object = RUN_ARGS) {
  const session = await connect(era, factory);
  // Without this, a call of a tool that is not there would also send nothing.
  await getTool(session, TOOL);
  return call(session, TOOL, { ...args });
}

describe.each(ERAS)('requests caused by run_agent_on_pr over the %s protocol', (era) => {
  it('on a call that runs out of its wait: its reads, one POST with the agent id, and polls only', async () => {
    const { fake } = await live();
    const result = await ask(era, serve(fake));
    expect(result.isError ?? false).toBe(false);
    expect(routes(fake)).toEqual([...BEFORE_POST, POST]);
    expect(violations(TOOL, 1, fake.requests)).toEqual([]);
    expect(fake.requests.at(-1)!.body).toBe(JSON.stringify({ agentId: SECURITY_ID }));
  });

  describe.each(BEFORE_POST.map((route, index) => [route, index + 1] as const))('when %s fails', (route, sent) => {
    it.each(FAILURES)('with %s sends no POST and nothing after it', async (_name, failure) => {
      const { fake } = await live();
      fake.on(route, failure);
      const result = await ask(era, serve(fake));
      expect(result.isError).toBe(true);
      expect(routes(fake)).toEqual(BEFORE_POST.slice(0, sent));
      expect(violations(TOOL, 1, fake.requests)).toEqual([]);
    });
  });

  it.each<[string, Scripted]>([
    ...FAILURES,
    ['a dropped connection', { handler: (req) => void req.socket.destroy() }],
    ['an unreadable 200', { body: '{"runs":[' }],
  ])('sends one POST, never a second, when the POST answers %s', async (_name, failure) => {
    const { fake } = await live();
    fake.on(POST, failure);
    const result = await ask(era, serve(fake));
    expect(result.isError).toBe(true);
    expect(posts(routes(fake))).toBe(1);
    expect(violations(TOOL, 1, fake.requests)).toEqual([]);
  });

  it.each(['GET /pulls/:id/runs', 'GET /pulls/:id/reviews'])(
    'sends one POST when %s fails after it',
    { timeout: 15_000 },
    async (route) => {
    const { fake, state } = await live();
    if (route.endsWith('/reviews')) {
      state.status = 'done';
      fake.on(route, { status: 500, json: {} });
    } else {
      fake.on(route, {
        handler: (_req, res) => {
          const failing = posts(routes(fake)) > 0;
          res.writeHead(failing ? 500 : 200, { 'content-type': 'application/json' });
          res.end('[]');
        },
      });
    }
    const result = await ask(era, createServerFactory({ apiUrl: fake.url, waitSeconds: 4 }));
    expect(result.isError).toBe(true);
    expect(posts(routes(fake))).toBe(1);
    expect(violations(TOOL, 1, fake.requests)).toEqual([]);
    },
  );

  it('with a stale cached pull id resolves it again and sends one POST', async () => {
    const { fake, state } = await live();
    const factory = serve(fake);
    await ask(era, factory);
    state.status = 'failed';
    const moved = PULLS.map((pull) => (pull.id === PULL_ID ? { ...pull, id: NEW_PULL_ID } : pull));
    fake.on('GET /repos/:id/pulls', { json: moved }).on(
      'GET /pulls/:id',
      json((path) =>
        path === `/pulls/${PULL_ID}`
          ? { status: 404, body: {} }
          : { body: { ...apiPullDetail, id: NEW_PULL_ID, head_sha: HEAD_SHA } },
      ),
    );
    const first = fake.requests.length;
    await ask(era, factory);
    expect(routes(fake, first)).toEqual([
      'GET /agents',
      'GET /pulls/:id',
      'GET /repos',
      'GET /repos/:id/pulls',
      'GET /pulls/:id',
      'GET /pulls/:id/runs',
      POST,
    ]);
    expect(requestsOf(fake).at(-1)).toBe(`POST /pulls/${NEW_PULL_ID}/review`);
    expect(violations(TOOL, 1, fake.requests.slice(first))).toEqual([]);
  });

  it.each(['cancels', 'times out'] as const)(
    'sends no POST when the client %s during a read before it',
    async (how) => {
      const { fake } = await live();
      fake.on('GET /pulls/:id', { handler: () => {} });
      const session = await connect(era, serve(fake));
      await getTool(session, TOOL);
      const controller = new AbortController();
      const outcome = session.client
        .callTool(
          { name: TOOL, arguments: { ...RUN_ARGS } },
          how === 'cancels' ? { signal: controller.signal } : { timeout: 500 },
        )
        .then(
          () => 'answered',
          () => 'gave up',
        );
      await vi.waitFor(() => expect(fake.requests).toHaveLength(4), { timeout: 2000 });
      if (how === 'cancels') controller.abort();
      expect(await outcome).toBe('gave up');
      await pause(200);
      expect(routes(fake)).toEqual(BEFORE_POST.slice(0, 4));
      expect(violations(TOOL, 1, fake.requests)).toEqual([]);
    },
  );

  it.each(['during the POST', 'while waiting'])('sends one POST when the client cancels %s', async (when) => {
    const { fake, listed } = await live({ postMs: when === 'during the POST' ? 600 : 0 });
    const session = await connect(era, serve(fake));
    await getTool(session, TOOL);
    const controller = new AbortController();
    const outcome = session.client
      .callTool({ name: TOOL, arguments: { ...RUN_ARGS } }, { signal: controller.signal })
      .then(
        () => 'answered',
        () => 'gave up',
      );
    const reached = () => (when === 'during the POST' ? posts(routes(fake)) : listed());
    await vi.waitFor(() => expect(reached()).toBe(1), { timeout: 2000 });
    if (when === 'while waiting') await pause(100);
    controller.abort();
    expect(await outcome).toBe('gave up');
    await pause(900);
    expect(routes(fake)).toEqual([...BEFORE_POST, POST]);
    expect(violations(TOOL, 1, fake.requests)).toEqual([]);
  });

  it('sends one POST for five calls at once', async () => {
    const { fake } = await live({ postMs: 200 });
    const factory = serve(fake);
    const results = await Promise.all(Array.from({ length: 5 }, () => ask(era, factory)));
    for (const result of results) expect(result.isError ?? false).toBe(false);
    expect(posts(routes(fake))).toBe(1);
    expect(violations(TOOL, 5, fake.requests)).toEqual([]);
  });

  it.each<[string, object, string[]]>([
    ['a value of the wrong type', { ...RUN_ARGS, pr: '482' }, []],
    ['an agent that is not an id', { ...RUN_ARGS, agent: 'Security Reviewer' }, []],
    ['a disabled agent', { ...RUN_ARGS, agent: DISABLED_ID }, ['GET /agents']],
  ])('sends no POST for %s', async (_name, args, sent) => {
    const { fake } = await live();
    const result = await ask(era, serve(fake), args);
    expect(result.isError).toBe(true);
    expect(routes(fake)).toEqual(sent);
    expect(violations(TOOL, 1, fake.requests)).toEqual([]);
  });

  it('sends no POST when the connection for it is refused, and says that no run was started', async () => {
    const { fake } = await live();
    fake.on('GET /pulls/:id/runs', {
      handler: (req, res) => {
        (req.socket as unknown as { server: Server }).server.close();
        res.writeHead(200, { 'content-type': 'application/json', connection: 'close' });
        res.end('[]');
      },
    });
    const result = await ask(era, serve(fake));
    expect(result.isError).toBe(true);
    expect(singleText(result)).toContain('No run was started');
    expect(routes(fake)).toEqual(BEFORE_POST);
  });
});
