import type { IncomingMessage, ServerResponse } from 'node:http';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DevDigestApi } from '../../src/api/client.js';
import { Failure } from '../../src/application/failures.js';
import type { AgentRecord } from '../../src/application/ports.js';
import { FakeApi } from '../fake-api.js';
import { apiAgents, securityReviewer } from '../fixtures/agents.js';

const BUDGET_MS = 10_000;
const MAX_BYTES = 16 * 1024 * 1024;
/** Stands in for the real budget, so that no test waits 10 s. */
const SHORT_MS = 300;
/** A call still open after this is reported as such, long before the real budget. */
const GIVE_UP_MS = 2_500;

let fake: FakeApi;
const callers: AbortController[] = [];
const realTimeout = AbortSignal.timeout.bind(AbortSignal);

beforeEach(async () => {
  fake = await new FakeApi().start();
});
afterEach(async () => {
  vi.restoreAllMocks();
  callers.splice(0).forEach((c) => c.abort());
  await fake.close();
});

/** Records the budgets the adapter asks for and hands out `signal()` instead. */
function substituteBudget(signal: () => AbortSignal = () => realTimeout(SHORT_MS)): number[] {
  const requested: number[] = [];
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    requested.push(ms);
    return signal();
  });
  return requested;
}

interface Outcome {
  /** `resolved`, `Failure:<kind>`, the error name, or `still pending`. Short, so a failure stays readable. */
  readonly is: string;
  readonly agents?: readonly AgentRecord[];
  readonly error?: unknown;
}

function list(api = new DevDigestApi(fake.url)) {
  const caller = new AbortController();
  callers.push(caller);
  let timer: NodeJS.Timeout | undefined;
  const settled = api.listAgents(caller.signal).then(
    (agents): Outcome => ({ is: 'resolved', agents }),
    (error: unknown): Outcome => ({
      is: error instanceof Failure ? `Failure:${error.kind}` : (error as Error).name,
      error,
    }),
  );
  const outcome = Promise.race([
    settled,
    new Promise<Outcome>((resolve) => (timer = setTimeout(resolve, GIVE_UP_MS, { is: 'still pending' }))),
  ]).finally(() => clearTimeout(timer));
  return { caller, outcome };
}

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

/** Scripts GET /agents and reports whether the API side saw the connection closed early. */
function serve(handler: Handler): { closedEarly: boolean } {
  const state = { closedEarly: false };
  fake.on('GET /agents', {
    handler: (req, res) => {
      res.on('close', () => (state.closedEarly = !res.writableFinished));
      handler(req, res);
    },
  });
  return state;
}

const expectClosed = (state: { closedEarly: boolean }) =>
  vi.waitFor(() => expect(state.closedEarly, 'the API-side connection stayed open').toBe(true), { timeout: 2000 });

const JSON_TYPE = { 'content-type': 'application/json' };

const STALLS: [string, Handler][] = [
  ['no response arrives', () => {}],
  ['headers arrive and no body', (_req, res) => void res.writeHead(200, JSON_TYPE).flushHeaders()],
  [
    'the body stalls midway',
    (_req, res) => {
      res.writeHead(200, { ...JSON_TYPE, 'content-length': '5000' });
      res.write('[{"id":');
    },
  ],
  [
    'the body keeps trickling and never ends',
    (_req, res) => {
      res.writeHead(200, JSON_TYPE);
      res.write('[');
      const timer = setInterval(() => res.write(' '), 20);
      res.on('close', () => clearInterval(timer));
    },
  ],
];

describe('time budget', () => {
  it('asks for 10 000 ms for a GET /agents', async () => {
    const requested = substituteBudget();
    fake.on('GET /agents', { json: apiAgents });
    expect((await list().outcome).is).toBe('resolved');
    expect(requested).toEqual([BUDGET_MS]);
  });

  it.each(STALLS)('is no_response and closes the connection when %s', async (_name, handler) => {
    const requested = substituteBudget();
    const state = serve(handler);
    const { is, error } = await list().outcome;
    expect(is).toBe('Failure:no_response');
    expect((error as Error).cause).toBeUndefined();
    expect(requested).toEqual([BUDGET_MS]);
    expect(fake.requests).toHaveLength(1); // not retried
    await expectClosed(state);
  });

  it('is given to each request afresh', async () => {
    const requested = substituteBudget();
    const api = new DevDigestApi(fake.url);
    serve(() => {});
    expect((await list(api).outcome).is).toBe('Failure:no_response');
    fake.on('GET /agents', { json: apiAgents });
    expect((await list(api).outcome).is).toBe('resolved');
    expect(requested).toEqual([BUDGET_MS, BUDGET_MS]);
  });

  it.each([
    ['before any response', STALLS[0]![1]],
    ['during a stalled body', STALLS[2]![1]],
  ])("the caller's abort %s still rejects with AbortError", async (_name, handler) => {
    const requested = substituteBudget(() => realTimeout(BUDGET_MS));
    const state = serve(handler);
    const { caller, outcome } = list();
    await vi.waitFor(() => expect(fake.requests).toHaveLength(1), { timeout: 2000 });
    caller.abort();
    expect((await outcome).is).toBe('AbortError');
    expect(requested).toEqual([BUDGET_MS]);
    await expectClosed(state);
  });

  it("the caller's abort wins when the budget runs out at the same moment", async () => {
    const budget = new AbortController();
    const requested = substituteBudget(() => budget.signal);
    serve(() => {});
    const { caller, outcome } = list();
    await vi.waitFor(() => expect(fake.requests).toHaveLength(1), { timeout: 2000 });
    budget.abort(new DOMException('timed out', 'TimeoutError'));
    caller.abort();
    expect((await outcome).is).toBe('AbortError');
    expect(requested).toEqual([BUDGET_MS]);
  });
});

/** A valid agent list of exactly `bytes` bytes, padded with trailing white space. */
function paddedList(bytes: number): Buffer {
  const json = Buffer.from(JSON.stringify(apiAgents));
  return Buffer.concat([json, Buffer.alloc(bytes - json.length, ' ')]);
}

/** A valid list of exactly `bytes` bytes, nearly all of them two-byte characters. */
function twoByteList(bytes: number): { body: Buffer; description: string } {
  const render = (description: string) => JSON.stringify([{ ...securityReviewer, description }]);
  const room = bytes - Buffer.byteLength(render(''));
  const description = 'ж'.repeat(Math.floor(room / 2)) + 'x'.repeat(room % 2);
  return { body: Buffer.from(render(description)), description };
}

const FRAMINGS: [string, (res: ServerResponse, body: Buffer) => void][] = [
  [
    'with content-length',
    (res, body) => void res.writeHead(200, { ...JSON_TYPE, 'content-length': String(body.length) }).end(body),
  ],
  [
    'chunked',
    (res, body) => {
      res.writeHead(200, JSON_TYPE);
      for (let at = 0; at < body.length; at += 1 << 20) res.write(body.subarray(at, at + (1 << 20)));
      res.end();
    },
  ],
];

describe('body limit of 16 MiB', () => {
  describe.each(FRAMINGS)('%s', (_name, send) => {
    it('accepts a valid body of exactly the limit', async () => {
      const body = paddedList(MAX_BYTES);
      expect(body.length).toBe(MAX_BYTES);
      serve((_req, res) => send(res, body));
      const { is, agents } = await list().outcome;
      expect(is).toBe('resolved');
      expect(agents).toHaveLength(apiAgents.length);
    });

    it('rejects one byte more as incompatible', async () => {
      serve((_req, res) => send(res, paddedList(MAX_BYTES + 1)));
      const { is, error } = await list().outcome;
      expect(is).toBe('Failure:incompatible');
      expect((error as Error).cause).toBeUndefined();
      expect(fake.requests).toHaveLength(1);
    });
  });

  it('accepts exactly the limit when most characters take two bytes', async () => {
    const { body, description } = twoByteList(MAX_BYTES);
    expect(body.length).toBe(MAX_BYTES);
    serve((_req, res) => void res.writeHead(200, JSON_TYPE).end(body));
    const { is, agents } = await list().outcome;
    expect(is).toBe('resolved');
    expect(agents![0]!.description === description, 'the description changed in transit').toBe(true);
  });

  it('counts bytes, not characters', async () => {
    const { body } = twoByteList(MAX_BYTES + 1);
    expect(body.length).toBe(MAX_BYTES + 1);
    expect(body.toString('utf8').length).toBeLessThan(MAX_BYTES);
    serve((_req, res) => void res.writeHead(200, JSON_TYPE).end(body));
    expect((await list().outcome).is).toBe('Failure:incompatible');
  });

  it('rejects a compressed body, even a small and valid one, without decoding it', async () => {
    const compressed = gzipSync(JSON.stringify(apiAgents));
    serve((_req, res) => {
      res.writeHead(200, { ...JSON_TYPE, 'content-encoding': 'gzip', 'content-length': String(compressed.length) });
      res.end(compressed);
    });
    const { is, error } = await list().outcome;
    expect(is).toBe('Failure:incompatible');
    expect((error as Error).cause).toBeUndefined();
    expect(fake.requests).toHaveLength(1);
  });

  // The limit counts received bytes. A body that would grow past it when decoded is never decoded.
  it('rejects a compressed body that is under the limit as received and over it when decoded', async () => {
    const compressed = gzipSync(paddedList(MAX_BYTES + 1));
    expect(compressed.length).toBeLessThan(MAX_BYTES);
    serve((_req, res) => {
      res.writeHead(200, { ...JSON_TYPE, 'content-encoding': 'gzip', 'content-length': String(compressed.length) });
      res.end(compressed);
    });
    expect((await list().outcome).is).toBe('Failure:incompatible');
  });

  it('gives up on a body that passes the limit and never ends, and releases the connection', async () => {
    const state = serve((_req, res) => {
      res.writeHead(200, JSON_TYPE);
      res.write(paddedList(MAX_BYTES + 1)); // and then nothing, without ending
    });
    // The real 10 s budget stays in place, so only the size limit can end this in time.
    expect((await list().outcome).is).toBe('Failure:incompatible');
    await expectClosed(state);
  });

  it('decodes multi-byte characters split across chunks', async () => {
    const description = 'é € 😀 ж';
    const body = Buffer.from(JSON.stringify([{ ...securityReviewer, description }]));
    // One cut inside every multi-byte character, after each of its leading bytes.
    const cuts = [...body.keys()].filter((i) => (body[i]! & 0xc0) === 0x80);
    expect(cuts).toHaveLength(1 + 2 + 3 + 1);
    serve((_req, res) => {
      res.writeHead(200, JSON_TYPE);
      const edges = [0, ...cuts, body.length];
      const step = (i: number): void => {
        if (i + 1 >= edges.length) return void res.end();
        res.write(body.subarray(edges[i], edges[i + 1]));
        setTimeout(step, 10, i + 1);
      };
      step(0);
    });
    const { is, agents } = await list().outcome;
    expect(is).toBe('resolved');
    expect(agents![0]!.description).toBe(description);
  });
});
