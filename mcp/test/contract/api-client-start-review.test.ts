import type { IncomingMessage, ServerResponse } from 'node:http';
import { format } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { DevDigestApi } from '../../src/api/client.js';
import { Failure, type FailureKind } from '../../src/application/failures.js';
import { FakeApi, type Scripted } from '../fake-api.js';
import { badIds, GOOD_IDS } from '../support/ids.js';

/**
 * Starting a run costs money. Two properties matter most: the request is never
 * sent twice, and a failure says "not started" only when that is certain.
 */
const PULL_ID = 'bbbbbbbb-0009-4bbb-8bbb-bbbbbbbbbbbb';
const AGENT_ID = 'dddddddd-0009-4ddd-8ddd-dddddddddddd';
const RUN_ID = 'cccccccc-0009-4ccc-8ccc-cccccccccccc';
const CANARY = 'CANARY-start-response';
const ROUTE = 'POST /pulls/:id/review';
const BUDGET_MS = 15_000;
const MAX_BYTES = 16 * 1024 * 1024;
const GIVE_UP_MS = 2_500;
const JSON_TYPE = { 'content-type': 'application/json' };

/** The answer of the real route (server/src/modules/reviews/routes.ts). */
const run = { run_id: RUN_ID, agent_id: AGENT_ID, agent_name: `${CANARY}-agent-name` };
const accepted = { pr_id: PULL_ID, runs: [run], reviews: [] };

let fake: FakeApi;
let log: MockInstance<typeof console.error>;
const realTimeout = AbortSignal.timeout.bind(AbortSignal);

beforeEach(async () => {
  fake = await new FakeApi().start();
  log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fake.close();
});

const logged = () => log.mock.calls.map((args) => format(...args));

interface Outcome {
  /** `resolved`, `Failure:<kind>`, the error name, or `still pending`. */
  readonly is: string;
  readonly value?: unknown;
  readonly error?: unknown;
}

function start(pullId = PULL_ID, agentId = AGENT_ID, url = fake.url): Promise<Outcome> {
  let timer: NodeJS.Timeout | undefined;
  const settled = new DevDigestApi(url).startReview(pullId, agentId).then(
    (value): Outcome => ({ is: 'resolved', value }),
    (error: unknown): Outcome => ({
      is: error instanceof Failure ? `Failure:${error.kind}` : (error as Error).name,
      error,
    }),
  );
  return Promise.race([
    settled,
    new Promise<Outcome>((resolve) => (timer = setTimeout(resolve, GIVE_UP_MS, { is: 'still pending' }))),
  ]).finally(() => clearTimeout(timer));
}

/** The failure has this kind and carries nothing of the response, the pull or the agent. */
function expectFailure(outcome: Outcome, kind: FailureKind): Failure {
  expect(outcome.is).toBe(`Failure:${kind}`);
  const failure = outcome.error as Failure;
  expect(failure.cause).toBeUndefined();
  const carried = JSON.stringify([failure.message, failure.stack, failure.details]) + logged().join('\n');
  for (const secret of [CANARY, PULL_ID, AGENT_ID]) expect(carried).not.toContain(secret);
  return failure;
}

type Handler = (req: IncomingMessage, res: ServerResponse) => void;
const answer = (scripted: Scripted) => fake.on(ROUTE, scripted);

describe('the request', () => {
  it('is exactly one POST with the agent id as the whole JSON body', async () => {
    answer({ json: accepted });
    expect((await start()).is).toBe('resolved');
    expect(fake.requests).toHaveLength(1);
    const request = fake.requests[0]!;
    expect([request.method, request.path]).toEqual(['POST', `/pulls/${PULL_ID}/review`]);
    expect(request.body).toBe(`{"agentId":"${AGENT_ID}"}`);
    expect(request.headers['content-type']).toBe('application/json');
    for (const header of ['origin', 'authorization', 'cookie']) expect(request.headers).not.toHaveProperty(header);
  });

  it('resolves the run id alone and writes nothing to stderr', async () => {
    answer({ json: accepted });
    const { is, value } = await start();
    expect(is).toBe('resolved');
    expect(value).toStrictEqual({ runId: RUN_ID });
    expect(log).not.toHaveBeenCalled();
  });

  it('ignores fields it does not know', async () => {
    answer({
      json: {
        ...accepted,
        runs: [{ ...run, extra: `${CANARY}-run` }],
        reviews: [{ summary: `${CANARY}-review` }],
        extra: `${CANARY}-body`,
      },
    });
    expect((await start()).value).toStrictEqual({ runId: RUN_ID });
  });

  it.each(GOOD_IDS)('accepts the ids %s', async (id) => {
    answer({ json: { ...accepted, runs: [{ ...run, run_id: id }] } });
    const { value } = await start(id, id);
    expect(value).toStrictEqual({ runId: id });
    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0]!.path.toLowerCase()).toBe(`/pulls/${id}/review`.toLowerCase());
    expect(fake.requests[0]!.body.toLowerCase()).toBe(`{"agentid":"${id}"}`.toLowerCase());
  });
});

const injections: [string, string][] = [
  ['a JSON break-out', `${AGENT_ID}","all":true,"x":"`],
  ['the word all', 'all'],
];

describe.each([
  ['pullId', PULL_ID, (id: string) => start(id, AGENT_ID)],
  ['agentId', AGENT_ID, (id: string) => start(PULL_ID, id)],
])('%s', (_name, valid, startWith) => {
  // The valid call afterwards shows that the id, and nothing else, stopped the first one.
  it.each([...badIds(valid), ...injections])('rejects %s as internal without a request', async (_case, id) => {
    answer({ json: accepted });
    expect((await startWith(id)).is).toBe('Failure:internal');
    expect(fake.requests).toHaveLength(0);
    expect((await start()).is).toBe('resolved');
    expect(fake.requests).toHaveLength(1);
  });
});

const STALLS: [string, Handler][] = [
  ['no response arrives', () => {}],
  ['headers arrive and no body', (_req, res) => void res.writeHead(200, JSON_TYPE).flushHeaders()],
  [
    'the body stalls midway',
    (_req, res) => {
      res.writeHead(200, { ...JSON_TYPE, 'content-length': '5000' });
      res.write('{"pr_id":');
    },
  ],
  [
    'the body keeps trickling and never ends',
    (_req, res) => {
      res.writeHead(200, JSON_TYPE);
      res.write('{');
      const timer = setInterval(() => res.write(' '), 20);
      res.on('close', () => clearInterval(timer));
    },
  ],
];

function substituteBudget(): number[] {
  const requested: number[] = [];
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    requested.push(ms);
    return realTimeout(300);
  });
  return requested;
}

describe('time budget', () => {
  it('asks for 15 000 ms for each call', async () => {
    const requested = substituteBudget();
    answer({ json: accepted });
    await start();
    await start();
    expect(requested).toEqual([BUDGET_MS, BUDGET_MS]);
  });

  it.each(STALLS)('is start_unknown, sent once, when %s', async (_name, handler) => {
    const requested = substituteBudget();
    let closedEarly = false;
    answer({
      handler: (req, res) => {
        res.on('close', () => (closedEarly = !res.writableFinished));
        handler(req, res);
      },
    });
    expectFailure(await start(), 'start_unknown');
    expect(requested).toEqual([BUDGET_MS]);
    expect(fake.requests).toHaveLength(1);
    await vi.waitFor(() => expect(closedEarly).toBe(true), { timeout: 2000 });
  });
});

const envelope = { error: { code: `${CANARY}-code`, message: `${CANARY} Agent not found` } };

/** Statuses that show the API rejected the request before it started anything. */
const NOT_STARTED: [number, FailureKind][] = [
  [400, 'internal'],
  [403, 'forbidden_host'],
  [404, 'pull_not_found'],
  [422, 'internal'],
  [429, 'rate_limited'],
];
/**
 * 421 is a trap: the Fetch standard resends a request after it, and Node's fetch
 * does so for a POST whose body it can replay.
 */
const UNKNOWN_STATUSES = [
  300, 301, 302, 303, 304, 307, 308,
  401, 402, 405, 406, 408, 409, 410, 413, 415, 418, 421, 423, 425, 451, 499,
  500, 501, 502, 503, 504, 507, 599,
];
const STATUSES: [number, FailureKind][] = [
  ...NOT_STARTED,
  ...UNKNOWN_STATUSES.map((status): [number, FailureKind] => [status, 'start_unknown']),
];

describe('non-2xx answers', () => {
  it.each(STATUSES)('%i is %s, sent once, with one status line', async (status, kind) => {
    const body = JSON.stringify(envelope);
    answer({
      status,
      headers: { ...JSON_TYPE, location: `/elsewhere?token=${CANARY}`, 'x-debug': CANARY, 'retry-after': '7' },
      body,
    });
    fake.on('GET /elsewhere', { json: accepted });
    fake.on('POST /elsewhere', { json: accepted });
    const failure = expectFailure(await start(), kind);
    expect(fake.requests.map((r) => `${r.method} ${r.path}`)).toEqual([`POST /pulls/${PULL_ID}/review`]);
    if (kind === 'rate_limited') expect(failure.details?.retryAfterSeconds).toBe(7);
    expect(logged()).toHaveLength(1);
    expect(logged()[0]).toMatch(new RegExp(`\\b${status}\\b`));
    expect(logged()[0]).not.toContain('/pulls');
  });

  it.each([
    ['missing', undefined],
    ['not a number', 'soon'],
  ])('429 with a Retry-After that is %s waits 60 seconds', async (_name, header) => {
    answer({ status: 429, ...(header === undefined ? {} : { headers: { 'retry-after': header } }), json: envelope });
    expect(expectFailure(await start(), 'rate_limited').details?.retryAfterSeconds).toBe(60);
  });

  it.each([307, 308])('%i to another server does not carry the POST there', async (status) => {
    const other = await new FakeApi().on('POST /pulls/:id/review', { json: accepted }).start();
    try {
      answer({ status, headers: { location: `${other.url}/pulls/${PULL_ID}/review` } });
      expectFailure(await start(), 'start_unknown');
      expect(other.requests).toHaveLength(0);
      expect(fake.requests).toHaveLength(1);
    } finally {
      await other.close();
    }
  });

  it.each([
    [500, 'start_unknown'],
    [429, 'rate_limited'],
  ] as const)('%i keeps its meaning (%s) when the error body is cut off', async (status, kind) => {
    answer({
      handler: (_req, res) => {
        res.writeHead(status, { 'content-length': '5000' });
        res.write(`{"error":"${CANARY}`);
        setTimeout(() => res.destroy(), 10);
      },
    });
    expectFailure(await start(), kind);
    expect(fake.requests).toHaveLength(1);
  });
});

const partial = (res: ServerResponse, headers: Record<string, string>) => {
  res.writeHead(200, { ...JSON_TYPE, ...headers });
  res.write(`{"pr_id":"${CANARY}`);
};
const LOST: [string, Handler][] = [
  ['closed before any response', (req) => void req.socket.destroy()],
  ['reset before any response', (req) => void req.socket.resetAndDestroy()],
  ['closed inside the status line', (req) => void req.socket.write('HTTP/1.1 2', () => req.socket.destroy())],
  ['answered with something that is not HTTP', (req) => void req.socket.end(`${CANARY} hello\r\n\r\n`)],
  ['closed mid-body', (_req, res) => (partial(res, { 'content-length': '5000' }), void setTimeout(() => res.destroy(), 10))],
  ['closed mid-chunked-body', (_req, res) => (partial(res, {}), void setTimeout(() => res.destroy(), 10))],
  ['reset mid-body', (req, res) => (partial(res, { 'content-length': '5000' }), void setTimeout(() => req.socket.resetAndDestroy(), 10))],
];

describe('network failures', () => {
  it('a refused connection is unavailable', async () => {
    const dead = await new FakeApi().start();
    const url = dead.url;
    await dead.close();
    expectFailure(await start(PULL_ID, AGENT_ID, url), 'unavailable');
  });

  it.each(LOST)('a connection %s is start_unknown and is not sent again', async (_name, handler) => {
    answer({ handler });
    expectFailure(await start(), 'start_unknown');
    expect(fake.requests).toHaveLength(1);
  });

  it('is not sent again when a reused connection is lost', async () => {
    const api = new DevDigestApi(fake.url);
    answer({ json: accepted });
    await expect(api.startReview(PULL_ID, AGENT_ID).catch((error: Failure) => error.kind)).resolves.toEqual({ runId: RUN_ID });
    answer({ handler: (req) => void req.socket.destroy() });
    await expect(api.startReview(PULL_ID, AGENT_ID).catch((error: Failure) => error.kind)).resolves.toBe('start_unknown');
    expect(fake.requests).toHaveLength(2);
  });
});

const runs = (value: unknown) => JSON.stringify({ ...accepted, runs: value });
const withRunId = (id: unknown) => runs([{ ...run, run_id: id }]);

const BAD_ANSWERS: [string, string][] = [
  ['HTML', `<html>${CANARY}</html>`],
  ['broken JSON', `{"pr_id":"${CANARY}`],
  ['an empty body', ''],
  ['null', 'null'],
  ['a list', JSON.stringify([run])],
  ['an empty object', '{}'],
  ['no runs field', JSON.stringify({ pr_id: PULL_ID, reviews: [] })],
  ['runs that are not a list', runs(run)],
  ['no run', runs([])],
  ['two runs', runs([run, { ...run, run_id: PULL_ID }])],
  ['a run without run_id', runs([{ agent_id: AGENT_ID, agent_name: CANARY }])],
  ['a run_id that is null', withRunId(null)],
  ['a run_id that is a number', withRunId(7)],
  ['an empty run_id', withRunId('')],
  ['a run_id that is a word', withRunId(`${CANARY}-id`)],
  ['a run_id with a traversal', withRunId(`../${RUN_ID}`)],
  ['a run_id with a trailing newline', withRunId(`${RUN_ID}\n`)],
];

describe('a 2xx answer that does not name one run', () => {
  it.each(BAD_ANSWERS)('%s is start_unknown', async (_name, body) => {
    answer({ headers: JSON_TYPE, body });
    expectFailure(await start(), 'start_unknown');
    expect(fake.requests).toHaveLength(1);
  });

  it('204 is start_unknown', async () => {
    answer({ status: 204 });
    expectFailure(await start(), 'start_unknown');
    expect(fake.requests).toHaveLength(1);
  });
});

/** A valid answer of exactly `bytes` bytes, padded with trailing white space. */
function padded(bytes: number): Buffer {
  const json = Buffer.from(JSON.stringify(accepted));
  return Buffer.concat([json, Buffer.alloc(bytes - json.length, ' ')]);
}

describe('body limit of 16 MiB', () => {
  it('accepts exactly the limit', async () => {
    answer({ handler: (_req, res) => void res.writeHead(200, JSON_TYPE).end(padded(MAX_BYTES)) });
    expect((await start()).value).toStrictEqual({ runId: RUN_ID });
  });

  it('is start_unknown for one byte more', async () => {
    answer({ handler: (_req, res) => void res.writeHead(200, JSON_TYPE).end(padded(MAX_BYTES + 1)) });
    expectFailure(await start(), 'start_unknown');
    expect(fake.requests).toHaveLength(1);
  });

  it('gives up on a body that passes the limit and never ends', async () => {
    let closedEarly = false;
    answer({
      handler: (_req, res) => {
        res.on('close', () => (closedEarly = !res.writableFinished));
        res.writeHead(200, JSON_TYPE);
        res.write(padded(MAX_BYTES + 1));
      },
    });
    // The real 15 s budget stays in place, so only the size limit can end this in time.
    expectFailure(await start(), 'start_unknown');
    await vi.waitFor(() => expect(closedEarly).toBe(true), { timeout: 2000 });
  });
});
