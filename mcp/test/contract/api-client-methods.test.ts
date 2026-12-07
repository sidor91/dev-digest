import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DevDigestApi } from '../../src/api/client.js';
import { FakeApi, type Scripted } from '../fake-api.js';
import { ADAPTER_READS, ADAPTER_REQUESTS, normalize } from '../support/allowlist.js';
import { OPERATION_NAMES as NAMES, OPERATIONS } from '../support/operations.js';

/** Across every adapter operation, only `startReview` sends anything but a GET. */
let fake: FakeApi;
beforeEach(async () => {
  fake = await new FakeApi().start();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fake.close();
});

/** Every route, for both methods, so that a wrong method is answered and recorded too. */
function everyRoute(scripted: (name: keyof DevDigestApi) => Scripted): void {
  for (const name of NAMES) {
    const path = ADAPTER_REQUESTS[name].split(' ')[1]!;
    for (const method of ['GET', 'POST']) fake.on(`${method} ${path}`, scripted(name));
  }
}

describe('the table of adapter operations', () => {
  it('covers every public method of the client', () => {
    const methods = Object.getOwnPropertyNames(DevDigestApi.prototype).filter((name) => name !== 'constructor');
    expect([...NAMES].sort()).toEqual(methods.sort());
    expect(Object.keys(ADAPTER_REQUESTS).sort()).toEqual(methods);
  });

  it('has one write, startReview, and otherwise the reads of the plan', () => {
    expect(NAMES.filter((name) => !ADAPTER_REQUESTS[name].startsWith('GET '))).toEqual(['startReview']);
    expect(NAMES.filter((name) => name !== 'startReview').map((name) => ADAPTER_REQUESTS[name]).sort()).toEqual(
      [...ADAPTER_READS].sort(),
    );
  });
});

const OUTCOMES: [string, (name: keyof DevDigestApi) => Scripted][] = [
  ['success', (name) => ({ json: OPERATIONS[name].body })],
  ['500', () => ({ status: 500, json: {} })],
  ['429', () => ({ status: 429, headers: { 'retry-after': '1' }, json: {} })],
  ['307 back to itself', () => ({ status: 307, headers: { location: '' } })],
  ['303 to a GET route', () => ({ status: 303, headers: { location: '/agents' } })],
  ['a lost connection', () => ({ handler: (req) => void req.socket.destroy() })],
  ['an unusable body', () => ({ body: 'x' })],
];

describe.each(NAMES)('%s', (name) => {
  it.each(OUTCOMES)('sends only its own request, once: %s', async (_outcome, scripted) => {
    everyRoute(scripted);
    await OPERATIONS[name].call(new DevDigestApi(fake.url)).catch(() => undefined);
    expect(fake.requests.map(normalize)).toEqual([ADAPTER_REQUESTS[name]]);
    expect(fake.requests[0]!.body === '').toBe(name !== 'startReview');
  });
});

it('one call of every operation makes exactly one POST in total', async () => {
  everyRoute((name) => ({ json: OPERATIONS[name].body }));
  const api = new DevDigestApi(fake.url);
  const results = await Promise.allSettled(NAMES.map((name) => OPERATIONS[name].call(api)));
  expect(results.filter((r) => r.status === 'rejected')).toEqual([]);
  expect(fake.requests.filter((r) => r.method === 'POST').map(normalize)).toEqual([ADAPTER_REQUESTS.startReview]);
  expect(fake.requests).toHaveLength(NAMES.length);
});
