import http, { type ClientRequest, type RequestOptions } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DevDigestApi } from '../../src/api/client.js';
import { FakeApi } from '../fake-api.js';
import { ADAPTER_REQUESTS, normalize } from '../support/allowlist.js';
import { OPERATION_NAMES, OPERATIONS } from '../support/operations.js';

/**
 * The adapter reaches the API directly, whatever the process-wide HTTP settings are.
 * Global fetch and http.globalAgent follow such settings (a proxy from the environment, a
 * replaced dispatcher), so no operation may go through either. Node 22.14 ignores the
 * proxy variables, so this observes the two doors instead of setting a proxy.
 */
type AddRequest = (request: ClientRequest, options: RequestOptions) => void;

/** Every use of a process-wide setting. The traps record and then let the request through. */
let used: string[];

beforeEach(() => {
  used = [];
  const realFetch = globalThis.fetch;
  vi.stubGlobal('fetch', (...args: Parameters<typeof fetch>) => {
    used.push(`global fetch: ${args[1]?.method ?? 'GET'} ${new URL(String(args[0])).pathname}`);
    return realFetch(...args);
  });
  // Every request of an agent passes through its addRequest.
  const agent = http.globalAgent as unknown as { addRequest: AddRequest };
  const realAddRequest = agent.addRequest;
  vi.spyOn(agent, 'addRequest').mockImplementation(function (this: unknown, request, options) {
    used.push(`http.globalAgent: ${request.method} ${request.path}`);
    realAddRequest.call(this, request, options);
  });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the traps', () => {
  it('see a request through global fetch and one through http.globalAgent', async () => {
    const fake = await new FakeApi().start();
    try {
      await (await fetch(`${fake.url}/by-fetch`)).text();
      await new Promise<void>((resolve, reject) => {
        http.get(`${fake.url}/by-agent`, (res) => res.resume().on('end', resolve)).on('error', reject);
      });
      expect(used).toEqual(['global fetch: GET /by-fetch', 'http.globalAgent: GET /by-agent']);
    } finally {
      await fake.close();
    }
  });
});

describe.each(['127.0.0.1', '::1'] as const)('with the API on %s', (host) => {
  it.each(OPERATION_NAMES)('%s reaches it without global fetch or http.globalAgent', async (name) => {
    const fake = new FakeApi().on(ADAPTER_REQUESTS[name], { json: OPERATIONS[name].body });
    await fake.start(host);
    try {
      const outcome = await OPERATIONS[name].call(new DevDigestApi(fake.url)).then(
        () => 'resolved',
        (error: unknown) => String(error),
      );
      expect(used).toEqual([]);
      expect(outcome).toBe('resolved');
      expect(fake.requests.map(normalize)).toEqual([ADAPTER_REQUESTS[name]]);
    } finally {
      await fake.close();
    }
  });
});
