import type { IncomingMessage, ServerResponse } from 'node:http';
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DevDigestApi } from '../../src/api/client.js';
import { Failure } from '../../src/application/failures.js';
import { FakeApi } from '../fake-api.js';
import { ADAPTER_REQUESTS } from '../support/allowlist.js';
import { OPERATION_NAMES, OPERATIONS, READ_NAMES } from '../support/operations.js';

/**
 * What the adapter asks of the connection, and what it does with an answer it cannot use:
 * it never decodes a content encoding, and no answer leaves a call hanging.
 */
type Operation = keyof DevDigestApi;

/** Far below the 10 s and 15 s budgets, which stay in place. */
const GIVE_UP_MS = 2_500;

let fake: FakeApi;
beforeEach(async () => {
  fake = await new FakeApi().start();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fake.close();
});

/** `resolved`, `Failure:<kind>`, the error name, or `still pending`. */
function outcomeOf(name: Operation): Promise<string> {
  let timer: NodeJS.Timeout | undefined;
  const settled = OPERATIONS[name].call(new DevDigestApi(fake.url)).then(
    () => 'resolved',
    (error: unknown) => {
      if (!(error instanceof Failure)) return (error as Error).name;
      expect(error.cause).toBeUndefined();
      return `Failure:${error.kind}`;
    },
  );
  return Promise.race([
    settled,
    new Promise<string>((resolve) => (timer = setTimeout(resolve, GIVE_UP_MS, 'still pending'))),
  ]).finally(() => clearTimeout(timer));
}

const json = (name: Operation) => Buffer.from(JSON.stringify(OPERATIONS[name].body));
const answer = (name: Operation, handler: (req: IncomingMessage, res: ServerResponse) => void) =>
  fake.on(ADAPTER_REQUESTS[name], { handler });
const encoded = (name: Operation, encoding: string, body: Buffer, status = 200) =>
  answer(name, (_req, res) => void res.writeHead(status, { 'content-type': 'application/json', 'content-encoding': encoding }).end(body));

describe('content encoding', () => {
  it.each(OPERATION_NAMES)('%s asks for no compression', async (name) => {
    fake.on(ADAPTER_REQUESTS[name], { json: OPERATIONS[name].body });
    expect(await outcomeOf(name)).toBe('resolved');
    expect(fake.requests[0]!.headers['accept-encoding']).toBe('identity');
  });

  const COMPRESSED: [string, (body: Buffer) => Buffer][] = [
    ['gzip', (body) => gzipSync(body)],
    ['br', (body) => brotliCompressSync(body)],
    ['deflate', (body) => deflateSync(body)],
  ];
  /** The bytes are plain JSON that would parse. The header alone refuses them. */
  const LABELS = ['gzip', 'x-gzip', 'br', 'deflate', 'zstd', 'compress', 'x-unknown', 'gzip, identity', 'identity, gzip'];

  describe.each([
    ['listAgents', 'Failure:incompatible'],
    ['startReview', 'Failure:start_unknown'],
  ] as const)('%s', (name, refused) => {
    it.each(COMPRESSED)('refuses a 2xx body compressed with %s', async (encoding, compress) => {
      encoded(name, encoding, compress(json(name)));
      expect(await outcomeOf(name)).toBe(refused);
      expect(fake.requests).toHaveLength(1);
    });

    it.each(LABELS)('refuses a 2xx answer labelled %j although the bytes would parse', async (encoding) => {
      encoded(name, encoding, json(name));
      expect(await outcomeOf(name)).toBe(refused);
      expect(fake.requests).toHaveLength(1);
    });

    it.each(['identity', 'Identity', 'IDENTITY'])('accepts content-encoding %s', async (encoding) => {
      encoded(name, encoding, json(name));
      expect(await outcomeOf(name)).toBe('resolved');
    });

    it('releases the connection of an encoded answer whose body never ends', async () => {
      let closed = false;
      answer(name, (_req, res) => {
        res.on('close', () => (closed = true));
        res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'x-unknown' });
        res.write(json(name));
      });
      expect(await outcomeOf(name)).toBe(refused);
      await vi.waitFor(() => expect(closed, 'the API-side connection stayed open').toBe(true), { timeout: 2000 });
    });
  });

  it.each(READ_NAMES.filter((name) => name !== 'listAgents'))('%s refuses a compressed body too', async (name) => {
    encoded(name, 'gzip', gzipSync(json(name)));
    expect(await outcomeOf(name)).toBe('Failure:incompatible');
    expect(fake.requests).toHaveLength(1);
  });

  it.each([
    ['listAgents', 500, 'Failure:server_error'],
    ['listAgents', 429, 'Failure:rate_limited'],
    ['startReview', 429, 'Failure:rate_limited'],
    ['startReview', 500, 'Failure:start_unknown'],
  ] as const)('%s still reads status %i from an encoded error answer', async (name, status, kind) => {
    encoded(name, 'gzip', gzipSync('{}'), status);
    expect(await outcomeOf(name)).toBe(kind);
    expect(fake.requests).toHaveLength(1);
  });
});

const SWITCH = 'HTTP/1.1 101 Switching Protocols\r\n';
const UPGRADE = `${SWITCH}Upgrade: websocket\r\nConnection: Upgrade\r\n\r\n`;
/** Answers that never give a usable response. The first three leave the connection open. */
const DEAD_ENDS: [string, (req: IncomingMessage) => void][] = [
  ['a 101 upgrade', (req) => void req.socket.write(UPGRADE)],
  ['a 101 upgrade followed by data', (req) => void req.socket.write(`${UPGRADE}hello`)],
  ['a 101 without upgrade headers', (req) => void req.socket.write(`${SWITCH}\r\n`)],
  ['a 101 upgrade, then a close', (req) => void req.socket.end(UPGRADE)],
  ['only 102 Processing, then a close', (req) => void req.socket.end('HTTP/1.1 102 Processing\r\n\r\n')],
  ['only 100 Continue, then a close', (req) => void req.socket.end('HTTP/1.1 100 Continue\r\n\r\n')],
  ['a clean close without a byte', (req) => void req.socket.end()],
];

describe.each([
  ['listAgents', 'Failure:no_response'],
  ['startReview', 'Failure:start_unknown'],
] as const)('%s without a usable response', (name, kind) => {
  it.each(DEAD_ENDS)('settles quickly after %s, and releases the connection', async (_answer, deadEnd) => {
    let closed = false;
    answer(name, (req) => {
      req.socket.on('close', () => (closed = true));
      deadEnd(req);
    });
    expect(await outcomeOf(name)).toBe(kind);
    expect(fake.requests).toHaveLength(1);
    await vi.waitFor(() => expect(closed, 'the API-side connection stayed open').toBe(true), { timeout: 2000 });
  });
});
