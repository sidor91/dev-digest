import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';

const DEFAULT_URL = 'http://127.0.0.1:3001';
const load = (value: string | undefined) => loadConfig({ DEVDIGEST_API_URL: value });

describe('loadConfig: DEVDIGEST_API_URL', () => {
  it.each([undefined, '', '   ', '\t\n'])('defaults to the local API for %j', (value) => {
    expect(load(value).apiUrl).toBe(DEFAULT_URL);
  });

  it('defaults when the variable is absent from env', () => {
    expect(loadConfig({}).apiUrl).toBe(DEFAULT_URL);
  });

  it.each([
    ['http://127.0.0.1:3001', 'http://127.0.0.1:3001'],
    ['http://127.0.0.1', 'http://127.0.0.1'],
    // `localhost` can resolve to ::1 while the API listens on 127.0.0.1 only.
    ['http://localhost:4000/', 'http://127.0.0.1:4000'],
    ['http://localhost:4000', 'http://127.0.0.1:4000'],
    ['http://localhost', 'http://127.0.0.1'],
    ['http://localhost/', 'http://127.0.0.1'],
    ['http://[::1]:8080', 'http://[::1]:8080'],
    ['http://[::1]:8080/', 'http://[::1]:8080'],
  ])('accepts loopback %s as %s', (input, origin) => {
    expect(load(input).apiUrl).toBe(origin);
  });

  it.each([
    'https://127.0.0.1:3001',
    'ftp://127.0.0.1',
    'ws://127.0.0.1:3001',
    'file:///etc/passwd',
    'http://0.0.0.0:3001',
    'http://127.0.0.1.evil.example',
    'http://localhost.evil.example',
    'http://evil.example',
    'http://192.168.0.1',
    'http://10.0.0.5:3001',
    'http://[::2]:3001',
    'http://localhost@evil.example/',
    'http://u:p@127.0.0.1:3001',
    'http://u@localhost:3001',
    'http://127.0.0.1:3001/api',
    'http://127.0.0.1:3001//',
    'http://127.0.0.1:3001/?x=1',
    'http://127.0.0.1:3001/#frag',
    'http://127.0.0.1:3001?x=1',
    'http://127.0.0.1:3001#frag',
    'http://127.0.0.1:3001?',
    'http://127.0.0.1:3001#',
    'not a url',
    '127.0.0.1:3001',
    'http://',
  ])('rejects %j', (value) => {
    expect(() => load(value)).toThrow();
  });

  it('accepts an upper-case scheme and host, returning the normalised origin', () => {
    expect(load('HTTP://LOCALHOST:4000').apiUrl).toBe('http://127.0.0.1:4000');
    expect(load('HTTP://LOCALHOST:4000/').apiUrl).toBe('http://127.0.0.1:4000');
    expect(load('http://LocalHost').apiUrl).toBe('http://127.0.0.1');
  });

  it.each([
    'http://127.0.0.2:3001',
    'http://127.1',
    'http://127a0b0c1:3001',
    'http://127.0.0.1:99999',
    'http://127.0.0.1:0x50',
    'http://2130706433:3001',
  ])('rejects %s with a message that names DEVDIGEST_API_URL', (value) => {
    let message = '';
    try {
      load(value);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain('DEVDIGEST_API_URL');
    expect(message).not.toContain(value);
  });

  it('names the variable in the error and never echoes the value', () => {
    const canary = 'CANARY-s3cret';
    const values = [
      `http://user:${canary}@127.0.0.1:3001`,
      `https://${canary}.example`,
      `http://127.0.0.1:3001/${canary}`,
      `http://127.0.0.1:3001/?token=${canary}`,
      `not a url ${canary}`,
    ];
    for (const value of values) {
      let message = '';
      try {
        load(value);
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message, value).toContain('DEVDIGEST_API_URL');
      expect(message, value).not.toContain(canary);
    }
  });
});

// The ports Node's fetch refuses (the WHATWG Fetch "bad port" list), as observed
// on Node 22.14. The first test below keeps the list grounded in the runtime.
const FETCH_BAD_PORTS = [
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95,
  101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179,
  389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587,
  601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061,
  6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
];
const ORDINARY_PORTS = [2, 80, 3001, 5999, 6001, 8080, 65535];

/** The error message for a rejected value, or `undefined` when it is accepted. */
const rejection = (value: string): string | undefined => {
  try {
    load(value);
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};

/**
 * What fetch does with a port before any connection: the stub dispatcher stands
 * where the socket would be opened, so this never touches the network.
 */
async function probeFetch(port: number) {
  let dispatched = false;
  const dispatcher = {
    dispatch(): never {
      dispatched = true;
      throw new Error('stub dispatcher');
    },
  } as unknown as NonNullable<RequestInit['dispatcher']>;
  const error: unknown = await fetch(`http://127.0.0.1:${port}/`, { dispatcher }).catch((e: unknown) => e);
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : undefined;
  return { port, refused: cause === 'bad port', dispatched };
}

describe('loadConfig: ports', () => {
  it("lists only ports that Node's fetch refuses before opening a connection", async () => {
    for (const port of FETCH_BAD_PORTS) {
      expect(await probeFetch(port)).toEqual({ port, refused: true, dispatched: false });
    }
    for (const port of ORDINARY_PORTS) {
      expect(await probeFetch(port)).toEqual({ port, refused: false, dispatched: true });
    }
  });

  it.each(ORDINARY_PORTS)('accepts ordinary port %i', (port) => {
    expect(load(`http://127.0.0.1:${port}`).apiUrl).toBe(new URL(`http://127.0.0.1:${port}`).origin);
  });

  it.each([
    'http://127.0.0.1:0',
    'http://127.0.0.1:00',
    'http://localhost:0/',
    'http://[::1]:0',
  ])('rejects port 0 in %s without repeating the value', (value) => {
    const message = rejection(value);
    expect(message, `${value} was accepted`).toBeDefined();
    expect(message).toContain('DEVDIGEST_API_URL');
    expect(message).not.toContain(value);
  });

  it.each([
    'http://127.0.0.1:6000',
    'http://127.0.0.1:06000/',
    'http://localhost:6000',
    'HTTP://LOCALHOST:10080/',
    'http://[::1]:6000',
    'http://127.0.0.1:22',
  ])('rejects the fetch-blocked port in %s without repeating the value', (value) => {
    const message = rejection(value);
    expect(message, `${value} was accepted`).toBeDefined();
    expect(message).toContain('DEVDIGEST_API_URL');
    expect(message).not.toContain(value);
  });

  it('rejects exactly port 0 and the ports fetch refuses, out of all ports', () => {
    const rejected: number[] = [];
    for (let port = 0; port <= 65535; port++) {
      if (rejection(`http://127.0.0.1:${port}`) !== undefined) rejected.push(port);
    }
    expect(rejected).toEqual([0, ...FETCH_BAD_PORTS]);
  });
});

describe('loadConfig: DEVDIGEST_MCP_WAIT_SECONDS', () => {
  const wait = (value: string | undefined) =>
    (loadConfig({ DEVDIGEST_MCP_WAIT_SECONDS: value }) as { waitSeconds?: number }).waitSeconds;

  it.each([undefined, '', '   ', '\t\n'])('defaults to 100 for %j', (value) => {
    expect(wait(value)).toBe(100);
  });

  it.each([
    ['10', 10],
    ['45', 45],
    ['600', 600],
    [' 30 ', 30],
    ['\t120\n', 120],
  ])('accepts %j as %i', (value, seconds) => {
    expect(wait(value)).toBe(seconds);
  });

  it.each(['9', '601', '0', '-100', '10.5', 'abc', '100s', '100 200', 'NaN', 'Infinity'])('rejects %j', (value) => {
    expect(() => wait(value)).toThrow('DEVDIGEST_MCP_WAIT_SECONDS');
  });

  it.each(['CANARY-wait', '98765', '12.75'])('does not repeat the rejected value %j', (value) => {
    let message = '';
    try {
      wait(value);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain('DEVDIGEST_MCP_WAIT_SECONDS');
    expect(message).not.toContain(value);
  });
});

describe('loadConfig: environment access', () => {
  it('reads only its two variables', () => {
    const reads: PropertyKey[] = [];
    const env = new Proxy({ DEVDIGEST_API_URL: 'http://localhost:4000' } as Record<string, string | undefined>, {
      get: (target, key) => (reads.push(key), target[key as string]),
      has: (target, key) => (reads.push(key), key in target),
      ownKeys: (target) => (reads.push('<ownKeys>'), Reflect.ownKeys(target)),
      getOwnPropertyDescriptor: (target, key) => (reads.push(key), Reflect.getOwnPropertyDescriptor(target, key)),
    });
    loadConfig(env);
    expect(new Set(reads)).toEqual(new Set(['DEVDIGEST_API_URL', 'DEVDIGEST_MCP_WAIT_SECONDS']));
  });
});
