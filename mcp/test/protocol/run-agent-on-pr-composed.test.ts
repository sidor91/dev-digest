/**
 * `run_agent_on_pr` as the real composition registers it, in both protocol eras:
 * its place and shape in `tools/list`, and the state it shares with
 * `get_findings` and between the servers of one factory. The clock is the real
 * one, so a call either waits one poll of 3 s, a wait of 2 s, or not at all.
 * Expected values come from plan sections 4 and 5, criteria C1, C21 and C26, and
 * the user's wording of the run tool's description (mcp/INSIGHTS.md, 2026-12-03).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServerFactory } from '../../src/composition.js';
import type { FakeApi } from '../fake-api.js';
import { SECURITY_ID } from '../fixtures/agents.js';
import { ARGS, requestsOf, runUuid } from '../fixtures/history.js';
import { violations } from '../support/allowlist.js';
import { liveRuns, STARTED_AT } from '../support/live-runs.js';
import { call, closeSessions, connect, ERAS, getTool, singleText, type Era } from '../support/protocol.js';
import { payloadOf } from '../support/results.js';
import { HEAD_SHA, NEW_RUN } from '../support/run-agent.js';
import { countSentences } from '../support/sentences.js';

/** Makes the building of a running reply fail, as a defect after the POST would. */
const reply = vi.hoisted(() => ({ broken: false }));
vi.mock('../../src/tools/result.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/tools/result.js')>();
  return {
    ...original,
    successResult: (payload: Record<string, unknown>) => {
      if (reply.broken) throw new TypeError('SECRET-message-of-a-reply');
      return original.successResult(payload);
    },
  };
});

const RUN_ARGS = { ...ARGS, agent: SECURITY_ID } as const;
const NEXT = 'Call get_findings with the same repo and pr and this run_id for the summary, reasons and fixes.';
const EARLIER =
  'This is an earlier result for the same commit. Call run_agent_on_pr again only if the user wants a new paid run.';
const NEXT_WHILE_RUNNING = 'Call get_findings with the same repo and pr and this run_id. Do not start another run.';

const READ_ONLY_LOCAL = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const TOOLS = [
  {
    name: 'list_agents',
    description: 'List reviewer agents configured in DevDigest. Call first to get the `agent` id for run_agent_on_pr.',
    annotations: READ_ONLY_LOCAL,
    inputs: [],
  },
  {
    name: 'run_agent_on_pr',
    description:
      'Review a GitHub pull request with one agent and wait for findings. Each run costs money, so call only with an agent the user named or confirmed; otherwise ask first. After a timeout, call get_findings first.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    inputs: ['agent', 'pr', 'repo'],
  },
  {
    name: 'get_findings',
    description:
      'Get the saved verdict and findings with reasons and fixes. Call after run_agent_on_pr, or to read an earlier review without paying.',
    annotations: { ...READ_ONLY_LOCAL, openWorldHint: true },
    inputs: ['agent', 'pr', 'repo', 'run_id'],
  },
  {
    name: 'get_conventions',
    description: "Get a repository's coding conventions accepted in DevDigest. Call before writing or reviewing its code.",
    annotations: READ_ONLY_LOCAL,
    inputs: ['repo'],
  },
  {
    name: 'get_blast_radius',
    description: 'Get what a pull request can break: direct callers of its changed symbols, with the endpoints and crons they reach. Call before reviewing or changing its code.',
    annotations: READ_ONLY_LOCAL,
    inputs: ['pr', 'repo'],
  },
];

const fakes: FakeApi[] = [];
beforeEach(() => {
  reply.broken = false;
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await closeSessions();
  await Promise.all(fakes.splice(0).map((f) => f.close()));
});
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function live(options?: Parameters<typeof liveRuns>[0]) {
  const made = await liveRuns(options);
  fakes.push(made.fake);
  return made;
}

type Factory = ReturnType<typeof createServerFactory>;

/** A call on its own server of the factory, with the requests it caused. */
async function ask(era: Era, fake: FakeApi, factory: Factory, tool = 'run_agent_on_pr', args: object = RUN_ARGS) {
  const first = fake.requests.length;
  const result = await call(await connect(era, factory), tool, { ...args });
  const sent = fake.requests.slice(first);
  return { result, sent, requests: requestsOf(fake).slice(first) };
}

/** A run call that the client gives up on, once its run is listed. The server has time to notice. */
async function givenUp(era: Era, factory: Factory, how: 'cancels' | 'times out', listed: () => number) {
  const session = await connect(era, factory);
  await getTool(session, 'run_agent_on_pr');
  const { client } = session;
  const controller = new AbortController();
  const outcome = client
    .callTool(
      { name: 'run_agent_on_pr', arguments: { ...RUN_ARGS } },
      how === 'cancels' ? { signal: controller.signal } : { timeout: 700 },
    )
    .then(
      () => 'answered',
      () => 'gave up',
    );
  await vi.waitFor(() => expect(listed()).toBe(1), { timeout: 2000 });
  if (how === 'cancels') {
    await pause(100);
    controller.abort();
  }
  expect(await outcome).toBe('gave up');
  await pause(200);
}

describe.each(ERAS)('the composed server over the %s protocol', (era) => {
  it('lists five tools in order, with their descriptions, annotations and flat inputs, and no HTTP', async () => {
    const { fake } = await live();
    const { client } = await connect(era, createServerFactory({ apiUrl: fake.url }));
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(TOOLS.map((tool) => tool.name));
    for (const [index, expected] of TOOLS.entries()) {
      const tool = tools[index]!;
      expect(tool.description, tool.name).toBe(expected.description);
      expect(countSentences(tool.description!), tool.name).toBeLessThanOrEqual(3);
      expect(tool.annotations, tool.name).toStrictEqual(expected.annotations);
      expect(tool, tool.name).not.toHaveProperty('outputSchema');
      const properties = (tool.inputSchema.properties ?? {}) as Record<string, { type?: unknown }>;
      expect(Object.keys(properties).sort(), tool.name).toEqual(expected.inputs);
      for (const property of Object.values(properties)) expect(['string', 'integer']).toContain(property.type);
    }
    expect(fake.requests).toEqual([]);
  });

  it('runs a review to its result, with progress, one POST and the same text and structure', { timeout: 15_000 }, async () => {
    const { fake, state, listed } = await live();
    const session = await connect(era, createServerFactory({ apiUrl: fake.url }));
    await getTool(session, 'run_agent_on_pr');
    const { client } = session;
    const messages: (string | undefined)[] = [];
    const pending = client.callTool(
      { name: 'run_agent_on_pr', arguments: { ...RUN_ARGS } },
      { onprogress: (progress) => void messages.push(progress.message) },
    );
    await vi.waitFor(() => expect(listed()).toBe(1), { timeout: 2000 });
    state.status = 'done';
    const result = await pending;

    const payload = payloadOf(result);
    expect(payload).toMatchObject({
      status: 'done', run_id: NEW_RUN, reuse: 'none', requested_head_sha: HEAD_SHA, blockers: 2, total: 2, next: NEXT,
    });
    expect(singleText(result)).toBe(JSON.stringify(payload));
    expect(messages).toEqual(['Preparing PR', 'Run started']);
    expect(violations('run_agent_on_pr', 1, fake.requests)).toEqual([]);
    const posts = fake.requests.filter((request) => request.method === 'POST');
    expect(posts.map((request) => request.body)).toEqual([JSON.stringify({ agentId: SECURITY_ID })]);
  });

  it('names the run when the reply of the tool cannot be built', async () => {
    const { fake, posts } = await live();
    reply.broken = true;
    const factory = createServerFactory({ apiUrl: fake.url, waitSeconds: 2 });
    const { result } = await ask(era, fake, factory);
    expect(result.isError).toBe(true);
    expect(singleText(result)).toContain(`get_findings with run_id ${NEW_RUN}`);
    expect(JSON.stringify(result)).not.toContain('SECRET');
    expect(posts()).toBe(1);
  });

  it('makes one POST for two calls at once over two servers', async () => {
    const { fake, posts } = await live({ postMs: 200 });
    const factory = createServerFactory({ apiUrl: fake.url, waitSeconds: 2 });
    const both = await Promise.all([ask(era, fake, factory), ask(era, fake, factory)]);
    expect(posts(), 'paid runs').toBe(1);
    const payloads = both.map(({ result }) => payloadOf(result));
    for (const payload of payloads) expect(payload).toMatchObject({ status: 'running', run_id: NEW_RUN });
    expect(payloads.map((payload) => payload.reuse).sort()).toEqual(['active', 'none']);
  });

  it.each(['cancels', 'times out'] as const)(
    'gives the result to the next call, with no POST, after a client that %s',
    async (how) => {
      const { fake, state, posts, listed } = await live();
      const factory = createServerFactory({ apiUrl: fake.url });
      await givenUp(era, factory, how, listed);
      state.status = 'done';

      const next = await ask(era, fake, factory);
      expect(posts(), 'a second paid run').toBe(1);
      expect(payloadOf(next.result)).toMatchObject({
        status: 'done', run_id: NEW_RUN, reuse: 'recovered', started_at: STARTED_AT, next: `${NEXT} ${EARLIER}`,
      });
      expect(violations('run_agent_on_pr', 1, next.sent)).toEqual([]);
    },
  );

  it('counts get_findings on another server as the delivery, over the same cached pull id', { timeout: 15_000 }, async () => {
    const { fake, state, posts, listed } = await live();
    const factory = createServerFactory({ apiUrl: fake.url, waitSeconds: 20 });
    await givenUp(era, factory, 'cancels', listed);
    state.status = 'done';

    const read = await ask(era, fake, factory, 'get_findings', { ...ARGS, run_id: NEW_RUN });
    expect(payloadOf(read.result)).toMatchObject({ status: 'done', run_id: NEW_RUN });
    expect(read.requests.filter((request) => request.includes('/repos'))).toEqual([]);
    expect(violations('get_findings', 1, read.sent)).toEqual([]);
    expect(posts()).toBe(1);

    // The next call of the same process starts a new run, which is done on its first poll.
    const next = await ask(era, fake, factory);
    expect(posts(), 'the delivered result was given again').toBe(2);
    expect(payloadOf(next.result)).toMatchObject({ status: 'done', run_id: runUuid(101), reuse: 'none' });
    expect(violations('run_agent_on_pr', 1, next.sent)).toEqual([]);
  });

  it('reaches the same run after a restart: get_findings when it is done, with no POST', async () => {
    const { fake, state, posts } = await live();
    const first = createServerFactory({ apiUrl: fake.url, waitSeconds: 2 });
    expect(payloadOf((await ask(era, fake, first)).result)).toStrictEqual({
      status: 'running', run_id: NEW_RUN, reuse: 'none', next: NEXT_WHILE_RUNNING,
    });

    // A restart is a new factory. The run is still running: it is joined as one made elsewhere.
    const restarted = createServerFactory({ apiUrl: fake.url, waitSeconds: 2 });
    const joined = await ask(era, fake, restarted);
    expect(payloadOf(joined.result)).toMatchObject({ run_id: NEW_RUN, reuse: 'active', requested_head_sha: null });

    state.status = 'done';
    for (const args of [{ ...ARGS, run_id: NEW_RUN }, { ...ARGS }]) {
      const read = await ask(era, fake, createServerFactory({ apiUrl: fake.url }), 'get_findings', args);
      expect(payloadOf(read.result)).toMatchObject({ status: 'done', run_id: NEW_RUN, total: 2 });
    }
    expect(posts(), 'a second paid run').toBe(1);
  });
});
