/**
 * The progress notifications of `run_agent_on_pr`, in both protocol eras, with a
 * real client, the real API adapter and a clock that runs 20 times fast. Expected
 * values come from plan section 5 (the progress rule). The exact rhythm is covered
 * with a driven clock in test/unit/review-run-progress.test.ts.
 *
 * What the server sends is observed, and made to fail, at `ctx.mcpReq.notify`.
 */
import type { McpServer } from '@modelcontextprotocol/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FakeApi } from '../fake-api.js';
import { SECURITY_ID, securityReviewer } from '../fixtures/agents.js';
import { ARGS, requestsOf, runRow, runUuid } from '../fixtures/history.js';
import { READ_CANARY } from '../fixtures/reads.js';
import { closeSessions, connect, ERAS, type Era, type ToolResult } from '../support/protocol.js';
import {
  expectAllowedRequests,
  json,
  NEW_RUN,
  OLD_RUN,
  postReviewOf,
  postsOf,
  runAgentServer,
  runFake,
} from '../support/run-agent.js';

const RUN_ARGS = { ...ARGS, agent: SECURITY_ID } as const;
const PREPARING = 'Preparing PR';
const STARTED = 'Run started';
const WAITING = /^Waiting, (\d+) s$/;
const NOTIFY_FAILURE = 'SECRET-message-of-a-notification';

const fakes: FakeApi[] = [];
const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown): void => void unhandled.push(reason);
beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  unhandled.length = 0;
  process.on('unhandledRejection', onUnhandled);
});
afterEach(async () => {
  process.off('unhandledRejection', onUnhandled);
  vi.restoreAllMocks();
  await closeSessions();
  await Promise.all(fakes.splice(0).map((f) => f.close()));
});
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A fake on which the started run is running for `polls` reads of the runs, 3 s
 * apart, and then has the status `end`.
 */
async function newFake(polls: number, end: 'done' | 'failed' = 'done'): Promise<FakeApi> {
  const fake = runFake();
  fakes.push(await fake.start());
  let reads = 0;
  return fake.on(
    'GET /pulls/:id/runs',
    json(() => {
      const old = runRow({ run_id: OLD_RUN, ran_at: '2026-12-03T00:00:00.000Z' });
      if (!fake.requests.some((request) => request.method === 'POST')) return { body: [old] };
      const status = ++reads > polls ? end : 'running';
      const done = status === 'done';
      return {
        body: [old, runRow({ run_id: NEW_RUN, status, score: done ? 12 : null, blockers: done ? 2 : null })],
      };
    }),
  );
}

/** About 18 s of the fast clock: long enough for a waiting message. */
const SHORT_RUN = 5;

interface Sent {
  readonly method: string;
  readonly params: { progressToken?: unknown; progress?: unknown; message?: string };
  /** The requests that the API had received when it was sent. */
  readonly requests: readonly string[];
  /** The tool had already returned. */
  readonly late: boolean;
}

/** How a notification fails: its promise rejects, or the call itself throws. */
type Fault = 'reject' | 'throw';

interface Observed {
  readonly result: ToolResult;
  /** Everything the server tried to send, including what is sent after the result. */
  readonly sent: readonly Sent[];
  /** The progress token that each call of the tool saw. */
  readonly tokens: readonly unknown[];
  /** What the progress callback of the client got. */
  readonly received: readonly { progress: number; message?: string }[];
  /** What the client could not handle, such as progress for a token it does not know. */
  readonly clientErrors: readonly Error[];
}

interface AskOptions {
  /** `callback` asks with a progress callback, as a client does. `none` sends no token. */
  readonly token?: 'callback' | 'none' | { readonly value: string | number };
  readonly fault?: (message: string) => Fault | undefined;
  readonly waitSeconds?: number;
}

async function ask(
  era: Era,
  fake: FakeApi,
  { token = 'callback', fault = () => undefined, waitSeconds = 100 }: AskOptions = {},
): Promise<Observed> {
  const sent: Sent[] = [];
  const tokens: unknown[] = [];
  const observe = (server: McpServer): void => {
    const register = server.registerTool.bind(server) as (...args: unknown[]) => any;
    server.registerTool = ((name: string, config: unknown, tool: (args: unknown, ctx: any) => Promise<unknown>) =>
      register(name, config, async (args: unknown, ctx: any) => {
        let returned = false;
        tokens.push(ctx.mcpReq._meta?.progressToken);
        const notify = (notification: { method: string; params: Sent['params'] }, options?: unknown) => {
          const { method, params } = notification;
          sent.push({ method, params, requests: requestsOf(fake), late: returned });
          const failing = fault(params.message ?? '');
          if (failing === 'throw') throw new Error(NOTIFY_FAILURE);
          if (failing === 'reject') return Promise.reject(new Error(NOTIFY_FAILURE));
          return ctx.mcpReq.notify(notification, options);
        };
        try {
          return await tool(args, { ...ctx, mcpReq: { ...ctx.mcpReq, notify } });
        } finally {
          returned = true;
        }
      })) as unknown as McpServer['registerTool'];
  };

  const { client } = await connect(era, runAgentServer(fake.url, { waitSeconds }, observe));
  const clientErrors: Error[] = [];
  client.onerror = (error) => void clientErrors.push(error);
  const received: { progress: number; message?: string }[] = [];
  const params = {
    name: 'run_agent_on_pr',
    arguments: { ...RUN_ARGS },
    ...(typeof token === 'object' ? { _meta: { progressToken: token.value } } : {}),
  };
  const result = await client.callTool(
    params,
    token === 'callback' ? { onprogress: (progress) => void received.push(progress) } : undefined,
  );
  return { result, sent, tokens, received, clientErrors };
}

const messagesOf = (sent: readonly Sent[]): string[] => sent.map((one) => one.params.message ?? '');

/** The part of a result that the model sees. */
const answerOf = ({ content, structuredContent, isError }: ToolResult) => ({ content, structuredContent, isError });

function expectIncreasing(values: readonly unknown[], name: string): void {
  for (const value of values) expect(Number.isFinite(value), `${name} is not a number`).toBe(true);
  (values as number[]).slice(1).forEach((value, i) => {
    expect(value, `${name} does not increase`).toBeGreaterThan((values as number[])[i]!);
  });
}

/** Preparing, started, then at least `waits` waiting messages, with growing values. */
function expectProgressSequence({ sent, tokens }: Observed, waits: number): void {
  const messages = messagesOf(sent);
  expect(messages.slice(0, 2)).toEqual([PREPARING, STARTED]);
  const waiting = messages.slice(2);
  expect(waiting.length, 'waiting messages').toBeGreaterThanOrEqual(waits);
  for (const message of waiting) expect(message).toMatch(WAITING);
  expectIncreasing(waiting.map((message) => Number(WAITING.exec(message)![1])), 'the seconds');
  expectIncreasing(sent.map((one) => one.params.progress), 'progress');
  for (const one of sent) {
    expect(one.method).toBe('notifications/progress');
    expect(one.params.progressToken).toBe(tokens[0]);
    expect(one.late, 'sent after the result').toBe(false);
  }
}

/** One run was asked for, and nothing else was written. */
function expectOneRunOnly(fake: FakeApi): void {
  expect(postsOf(requestsOf(fake))).toEqual([postReviewOf()]);
  expectAllowedRequests(fake.requests);
}

describe.each(ERAS)('run_agent_on_pr progress over the %s protocol', (era) => {
  describe('a request with a progress token', () => {
    it('gets preparing, started and waiting messages with increasing values', async () => {
      // About 27 s of the fast clock: two waiting messages.
      const fake = await newFake(8);
      const observed = await ask(era, fake);

      expect(observed.result.structuredContent).toMatchObject({ status: 'done', run_id: NEW_RUN });
      expectProgressSequence(observed, 2);
      const seconds = messagesOf(observed.sent).slice(2).map((message) => Number(WAITING.exec(message)![1]));
      // Wide margins: 1 s of the fast clock is 50 ms here. The driven clock checks them closely.
      expect(seconds[0]).toBeGreaterThanOrEqual(9);
      expect(seconds[0]).toBeLessThanOrEqual(18);
      expect(seconds[1]! - seconds[0]!).toBeGreaterThanOrEqual(8);
      expect(seconds[1]! - seconds[0]!).toBeLessThanOrEqual(15);

      // They reach the client, not only the server's own method.
      expect(observed.received.map(({ progress, message }) => ({ progress, message }))).toStrictEqual(
        observed.sent.map(({ params }) => ({ progress: params.progress, message: params.message })),
      );
      expect(observed.clientErrors).toEqual([]);

      const [preparing, started] = observed.sent;
      expect(preparing!.requests, 'requests before preparing').toEqual([]);
      expect(started!.requests, 'requests before started').toContain(postReviewOf());
      expectOneRunOnly(fake);
    });

    it.each<[string, string | number]>([
      ['the number 0', 0],
      ['a string', 'token-of-the-client'],
    ])('gets them when the token is %s', async (_name, value) => {
      const observed = await ask(era, await newFake(SHORT_RUN), { token: { value } });
      expect(observed.tokens).toEqual([value]);
      expectProgressSequence(observed, 1);
    });
  });

  describe('a request without a progress token', () => {
    it('gets no notification', async () => {
      const fake = await newFake(SHORT_RUN);
      const observed = await ask(era, fake, { token: 'none' });
      await pause(100);
      expect(observed.tokens).toEqual([undefined]);
      expect(observed.sent).toEqual([]);
      expect(observed.clientErrors).toEqual([]);
      expect(observed.result.structuredContent).toMatchObject({ status: 'done', run_id: NEW_RUN });
    });

    it.each<[string, number, 'done' | 'failed', number]>([
      ['a done run', SHORT_RUN, 'done', 100],
      ['a run still running', Infinity, 'done', 20],
      ['a failed run', SHORT_RUN, 'failed', 100],
    ])('gets the same result for %s as a request with a token', async (_name, polls, end, waitSeconds) => {
      const without = await ask(era, await newFake(polls, end), { token: 'none', waitSeconds });
      const withToken = await ask(era, await newFake(polls, end), { waitSeconds });
      expect(answerOf(withToken.result)).toStrictEqual(answerOf(without.result));
      expect(without.sent).toEqual([]);
      expect(messagesOf(withToken.sent)).toContain(STARTED);
    });
  });

  describe('a call that starts no run', () => {
    it.each<[string, (fake: FakeApi) => void, number]>([
      [
        'the agent is disabled',
        (fake) => fake.on('GET /agents', { json: [{ ...securityReviewer, enabled: false }] }),
        0,
      ],
      ['the agent is not listed', (fake) => fake.on('GET /agents', { json: [{ ...securityReviewer, id: runUuid(55) }] }), 0],
      ['a read before the POST fails', (fake) => fake.on('GET /pulls/:id', { status: 500, json: {} }), 0],
      [
        'the POST fails',
        // A 500 leaves open whether a run was started, so no new run may be listed after it.
        (fake) =>
          fake
            .on('POST /pulls/:id/review', { status: 500, json: { error: READ_CANARY } })
            .on('GET /pulls/:id/runs', { json: [runRow({ run_id: OLD_RUN })] }),
        1,
      ],
    ])('says only that it is preparing when %s', async (_name, change, posts) => {
      const fake = await newFake(SHORT_RUN);
      change(fake);
      const observed = await ask(era, fake);
      await pause(100);

      expect(observed.result.isError).toBe(true);
      expect(postsOf(requestsOf(fake))).toHaveLength(posts);
      expect(messagesOf(observed.sent)).toEqual([PREPARING]);
      expect(observed.sent[0]!.late).toBe(false);
    });
  });

  describe('a call that has its outcome', () => {
    it.each<[string, number, 'done' | 'failed', number]>([
      ['done', SHORT_RUN, 'done', 100],
      ['still running', Infinity, 'done', 20],
      ['failed', SHORT_RUN, 'failed', 100],
    ])('sends nothing more once it is %s', async (_name, polls, end, waitSeconds) => {
      const observed = await ask(era, await newFake(polls, end), { waitSeconds });
      const atTheEnd = messagesOf(observed.sent);
      // 24 s of the fast clock: two more waiting messages, if anything still ran.
      await pause(1_200);

      expect(messagesOf(observed.sent)).toEqual(atTheEnd);
      expect(atTheEnd.slice(0, 2)).toEqual([PREPARING, STARTED]);
      expect(atTheEnd.some((message) => WAITING.test(message))).toBe(true);
      expect(observed.sent.filter((one) => one.late)).toEqual([]);
      expect(observed.clientErrors).toEqual([]);
    });
  });

  describe('a notification that fails', () => {
    const FAULTS: Fault[] = ['reject', 'throw'];
    const WHICH: [string, (message: string) => boolean, RegExp][] = [
      ['every', () => true, /^Preparing PR$/],
      ['the preparing', (message) => message === PREPARING, /^Preparing PR$/],
      ['the started', (message) => message === STARTED, /^Run started$/],
      ['each waiting', (message) => WAITING.test(message), WAITING],
    ];
    const CASES = FAULTS.flatMap((fault) =>
      WHICH.map(([name, hits, attempted]) => [name, fault, hits, attempted] as const),
    );

    // The result of the same run without progress, asked for once.
    let baseline: ReturnType<typeof answerOf> | undefined;

    it.each(CASES)('does not change the result: %s message, by %s', async (_name, fault, hits, attempted) => {
      baseline ??= answerOf((await ask(era, await newFake(SHORT_RUN), { token: 'none' })).result);
      const fake = await newFake(SHORT_RUN);
      const observed = await ask(era, fake, { fault: (message) => (hits(message) ? fault : undefined) });
      await pause(100);

      // The failure has to have happened for the rest to say anything.
      expect(messagesOf(observed.sent).filter((message) => attempted.test(message))).not.toEqual([]);
      expect(answerOf(observed.result)).toStrictEqual(baseline);
      expect(observed.result.structuredContent).toMatchObject({ status: 'done', run_id: NEW_RUN });
      expectOneRunOnly(fake);
      expect(unhandled).toEqual([]);
    });

    it.each(FAULTS)('keeps the run id of a run still running, by %s', async (fault) => {
      const fake = await newFake(Infinity);
      const observed = await ask(era, fake, { fault: () => fault, waitSeconds: 20 });
      await pause(100);

      expect(observed.sent, 'nothing was sent').not.toEqual([]);
      expect(observed.result.isError ?? false).toBe(false);
      expect(observed.result.structuredContent).toMatchObject({ status: 'running', run_id: NEW_RUN });
      expectOneRunOnly(fake);
      expect(unhandled).toEqual([]);
    });
  });
});
