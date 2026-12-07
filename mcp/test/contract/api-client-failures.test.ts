import type { IncomingMessage, ServerResponse } from 'node:http';
import { format } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { DevDigestApi } from '../../src/api/client.js';
import { Failure, type FailureKind } from '../../src/application/failures.js';
import { FakeApi, type Scripted } from '../fake-api.js';
import { apiAgents } from '../fixtures/agents.js';

const CANARY = 'CANARY-response';

let fake: FakeApi;
let log: MockInstance<typeof console.error>;
beforeEach(async () => {
  fake = await new FakeApi().start();
  log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fake.close();
});

/** The lines as the console would print them, so that logged objects are visible too. */
const logged = () => log.mock.calls.map((args) => format(...args));

const rejection = (url = fake.url, signal: AbortSignal = new AbortController().signal): Promise<unknown> =>
  new DevDigestApi(url).listAgents(signal).then(
    () => undefined,
    (error: unknown) => error,
  );

async function failureFor(scripted: Scripted): Promise<Failure> {
  fake.on('GET /agents', scripted);
  const error = await rejection();
  expect(error).toBeInstanceOf(Failure);
  return error as Failure;
}

const envelope = (code: string) => ({ error: { code, message: `${CANARY}-message SELECT * FROM agents` } });

const STATUSES: [number, FailureKind][] = [
  [301, 'incompatible'],
  [304, 'incompatible'],
  [307, 'incompatible'],
  [400, 'internal'],
  [401, 'internal'],
  [403, 'forbidden_host'],
  [404, 'incompatible'],
  [405, 'internal'],
  [409, 'internal'],
  [422, 'internal'],
  [429, 'rate_limited'],
  [500, 'server_error'],
  [501, 'server_error'],
  [502, 'server_error'],
  [503, 'server_error'],
  [504, 'server_error'],
  [599, 'server_error'],
];

describe('non-2xx answers', () => {
  it.each(STATUSES)('%i on GET /agents is %s', async (status, kind) => {
    const failure = await failureFor({ status, json: envelope('internal_error') });
    expect(failure.kind).toBe(kind);
    expect(failure.cause).toBeUndefined();
    expect(JSON.stringify([failure.message, failure.stack, failure.details])).not.toContain(CANARY);
    expect(fake.requests).toHaveLength(1);
  });

  it.each(STATUSES)('%i writes exactly one stderr line with the status and nothing from the response', async (status) => {
    fake.on('GET /agents', {
      handler: (_req, res) => {
        res.writeHead(status, `${CANARY}-reason`, {
          'content-type': 'application/json',
          'x-debug': `${CANARY}-header`,
          location: `/elsewhere?token=${CANARY}-query`,
          'retry-after': '4271',
        });
        res.end(JSON.stringify(envelope(`${CANARY}-code`)));
      },
    });
    await rejection();
    expect(logged()).toHaveLength(1);
    const line = logged()[0]!;
    expect(line).toMatch(new RegExp(`\\b${status}\\b`));
    expect(line).not.toContain('\n');
    expect(line).not.toContain('CANARY');
    expect(line).not.toContain('SELECT');
    expect(line).not.toContain('4271');
    expect(line).not.toContain('token=');
  });

  it('classifies by status when the connection is lost during the error body', async () => {
    const failure = await failureFor({
      handler: (_req, res) => {
        res.writeHead(500, { 'content-length': '5000' });
        res.write('{"error":');
        setTimeout(() => res.destroy(), 10);
      },
    });
    expect(failure.kind).toBe('server_error');
  });
});

describe('429 Retry-After', () => {
  const limited = (retryAfter?: string): Scripted => ({
    status: 429,
    json: envelope('internal_error'),
    ...(retryAfter === undefined ? {} : { headers: { 'retry-after': retryAfter } }),
  });

  it.each([
    ['1', 1],
    ['7', 7],
    ['60', 60],
    ['120', 120],
  ])('%j is %i seconds', async (header, seconds) => {
    const failure = await failureFor(limited(header));
    expect(failure.kind).toBe('rate_limited');
    expect(failure.details?.retryAfterSeconds).toBe(seconds);
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['zero', '0'],
    ['negative', '-5'],
    ['a fraction', '1.5'],
    ['words', 'soon'],
    ['digits with a suffix', '12abc'],
    ['exponent notation', '1e3'],
    ['hexadecimal', '0x10'],
    ['an HTTP date', 'Wed, 21 Oct 2026 07:28:00 GMT'],
  ])('a header that is %s means 60 seconds', async (_name, header) => {
    const failure = await failureFor(limited(header));
    expect(failure.kind).toBe('rate_limited');
    expect(failure.details?.retryAfterSeconds).toBe(60);
  });
});

describe('network failures', () => {
  it('a refused connection is unavailable', async () => {
    const dead = await new FakeApi().start();
    const url = dead.url;
    await dead.close();
    const error = await rejection(url);
    expect(error).toBeInstanceOf(Failure);
    expect((error as Failure).kind).toBe('unavailable');
  });

  const partial = (res: ServerResponse, headers: Record<string, string>) => {
    res.writeHead(200, { 'content-type': 'application/json', ...headers });
    res.write('[{"id":');
  };
  const LOST: [string, (req: IncomingMessage, res: ServerResponse) => void][] = [
    ['closed before any response', (req) => void req.socket.destroy()],
    ['reset before any response', (req) => void req.socket.resetAndDestroy()],
    ['closed inside the status line', (req) => void req.socket.write('HTTP/1.1 2', () => req.socket.destroy())],
    ['closed mid-body', (_req, res) => (partial(res, { 'content-length': '5000' }), void setTimeout(() => res.destroy(), 10))],
    ['closed mid-chunked-body', (_req, res) => (partial(res, {}), void setTimeout(() => res.destroy(), 10))],
    ['reset mid-body', (req, res) => (partial(res, { 'content-length': '5000' }), void setTimeout(() => req.socket.resetAndDestroy(), 10))],
  ];

  it.each(LOST)('a connection %s after the request was sent is no_response', async (_name, handler) => {
    const failure = await failureFor({ handler });
    expect(fake.requests).toHaveLength(1); // sent once, not retried
    expect(failure.kind).toBe('no_response');
    expect(failure.cause).toBeUndefined();
  });
});

describe('no stderr line', () => {
  it('for a successful answer', async () => {
    fake.on('GET /agents', { json: apiAgents });
    await new DevDigestApi(fake.url).listAgents(new AbortController().signal);
    expect(log).not.toHaveBeenCalled();
  });

  it('for a call aborted while the API delays', async () => {
    fake.on('GET /agents', { status: 500, json: envelope('x'), delayMs: 5000 });
    const controller = new AbortController();
    const pending = rejection(fake.url, controller.signal);
    await vi.waitFor(() => expect(fake.requests).toHaveLength(1), { timeout: 2000 });
    controller.abort();
    expect(await pending).toMatchObject({ name: 'AbortError' });
    expect(log).not.toHaveBeenCalled();
  });

  it('for an already aborted call', async () => {
    expect(await rejection(fake.url, AbortSignal.abort())).toMatchObject({ name: 'AbortError' });
    expect(log).not.toHaveBeenCalled();
  });
});
