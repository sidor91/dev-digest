import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Failure } from '../../src/application/failures.js';
import { DevDigestApi } from '../../src/api/client.js';
import { FakeApi } from '../fake-api.js';
import { apiAgents, disabledReviewer, securityReviewer, twinReviewer } from '../fixtures/agents.js';

type Outcome<T> = { ok: true; value: T } | { ok: false; error: unknown };
const capture = <T>(p: Promise<T>): Promise<Outcome<T>> =>
  p.then((value) => ({ ok: true as const, value }), (error: unknown) => ({ ok: false as const, error }));

const CANARY = 'CANARY-api-message';
let fake: FakeApi;
const client = () => new DevDigestApi(fake.url);
const list = (api = client(), signal: AbortSignal = new AbortController().signal) => capture(api.listAgents(signal));

/** The rejection must be a Failure of this kind; asserts on the value, not on a throw. */
function expectFailure(outcome: Outcome<unknown>, kind: Failure['kind']): Failure {
  expect(outcome).toMatchObject({ ok: false });
  const error = (outcome as { error: unknown }).error;
  expect(error).toBeInstanceOf(Failure);
  expect((error as Failure).kind).toBe(kind);
  return error as Failure;
}

beforeEach(async () => {
  fake = await new FakeApi().start();
});
afterEach(() => fake.close());

describe('DevDigestApi.listAgents', () => {
  it('sends exactly one bare GET /agents', async () => {
    fake.on('GET /agents', { json: apiAgents });
    await list();
    expect(fake.requests).toHaveLength(1);
    const req = fake.requests[0]!;
    expect([req.method, req.path, req.body]).toEqual(['GET', '/agents', '']);
    for (const h of ['origin', 'authorization', 'cookie']) expect(req.headers).not.toHaveProperty(h);
  });

  it('maps to AgentRecord, keeps disabled agents, null cost and API order', async () => {
    fake.on('GET /agents', { json: apiAgents });
    const out = await list();
    expect(out).toEqual({ ok: true, value: expect.anything() });
    expect((out as { value: unknown }).value).toStrictEqual([
      { id: securityReviewer.id, name: 'Security Reviewer', description: securityReviewer.description, model: securityReviewer.model, enabled: true, avgCostUsd: 0.0421 },
      { id: disabledReviewer.id, name: 'Legacy Reviewer', description: disabledReviewer.description, model: disabledReviewer.model, enabled: false, avgCostUsd: null },
      { id: twinReviewer.id, name: 'Security Reviewer', description: twinReviewer.description, model: twinReviewer.model, enabled: true, avgCostUsd: 0 },
    ]);
  });

  it('drops unknown and extra fields without failing', async () => {
    fake.on('GET /agents', {
      json: [{ ...securityReviewer, surprise: 'x', stats_7d: { ...securityReviewer.stats_7d, extra: 1 } }],
    });
    const out = await list();
    expect(out).toMatchObject({ ok: true });
    expect((out as { value: unknown }).value).toStrictEqual([
      { id: securityReviewer.id, name: 'Security Reviewer', description: securityReviewer.description, model: securityReviewer.model, enabled: true, avgCostUsd: 0.0421 },
    ]);
  });

  describe('an incompatible response', () => {
    const without = (path: string[]) => {
      const copy = structuredClone(securityReviewer) as unknown as Record<string, Record<string, unknown>>;
      let node: Record<string, unknown> = copy;
      for (const key of path.slice(0, -1)) node = node[key] as Record<string, unknown>;
      delete node[path.at(-1)!];
      return copy;
    };
    const withValue = (key: string, value: unknown) => ({ ...securityReviewer, [key]: value });
    const one = (agent: unknown) => [agent];

    const bodies: [string, unknown][] = [
      ['missing id', one(without(['id']))],
      ['missing name', one(without(['name']))],
      ['missing description', one(without(['description']))],
      ['missing model', one(without(['model']))],
      ['missing enabled', one(without(['enabled']))],
      ['missing stats_7d', one(without(['stats_7d']))],
      ['missing stats_7d.avg_cost_usd', one(without(['stats_7d', 'avg_cost_usd']))],
      ['id is a number', one(withValue('id', 7))],
      ['name is null', one(withValue('name', null))],
      ['description is a number', one(withValue('description', 1))],
      ['model is an object', one(withValue('model', {}))],
      ['enabled is a string', one(withValue('enabled', 'true'))],
      ['stats_7d is a string', one(withValue('stats_7d', 'none'))],
      ['stats_7d is null', one(withValue('stats_7d', null))],
      ['avg_cost_usd is a string', one(withValue('stats_7d', { ...securityReviewer.stats_7d, avg_cost_usd: '0.1' }))],
      ['one bad item among good ones', [securityReviewer, { ...disabledReviewer, enabled: 1 }]],
      ['an object instead of an array', { agents: apiAgents }],
      ['null', null],
      ['an array of non-objects', ['x']],
    ];
    it.each(bodies)('%s', async (_name, value) => {
      fake.on('GET /agents', { json: value });
      expectFailure(await list(), 'incompatible');
    });

    it.each([
      ['HTML', { body: '<html><body>Not an API</body></html>', headers: { 'content-type': 'text/html' } }],
      ['broken JSON', { body: '[{"id": ', headers: { 'content-type': 'application/json' } }],
      ['an empty body', { body: '' }],
    ])('%s', async (_name, scripted) => {
      fake.on('GET /agents', scripted);
      expectFailure(await list(), 'incompatible');
    });
  });

  describe('redirects', () => {
    let second: FakeApi;
    beforeEach(async () => {
      second = await new FakeApi().start();
      second.on('GET /agents', { json: apiAgents });
    });
    afterEach(() => second.close());

    it.each([301, 302, 307, 308])('%i to another path is not followed', async (status) => {
      fake.on('GET /agents', { status, headers: { location: '/elsewhere' } });
      fake.on('GET /elsewhere', { json: apiAgents });
      expectFailure(await list(), 'incompatible');
      expect(fake.requests.map((r) => r.path)).toEqual(['/agents']);
    });

    it.each([301, 302, 307, 308])('%i to another server is not followed', async (status) => {
      fake.on('GET /agents', { status, headers: { location: `${second.url}/agents` } });
      expectFailure(await list(), 'incompatible');
      expect(second.requests).toHaveLength(0);
    });
  });

  describe('unreachable API', () => {
    it('connection refused is unavailable', async () => {
      const dead = new FakeApi();
      await dead.start();
      const api = new DevDigestApi(dead.url);
      await dead.close();
      expectFailure(await list(api), 'unavailable');
    });

    it('a socket destroyed mid-response is no_response', async () => {
      fake.on('GET /agents', {
        handler: (_req, res) => {
          res.writeHead(200, { 'content-type': 'application/json', 'content-length': '5000' });
          res.write('[{"id":');
          setTimeout(() => res.destroy(), 10);
        },
      });
      expectFailure(await list(), 'no_response');
    });
  });

  describe('HTTP error statuses', () => {
    it.each<[number, Failure['kind']]>([
      [500, 'server_error'],
      [404, 'incompatible'],
      [403, 'forbidden_host'],
      [429, 'rate_limited'],
    ])('%i rejects with a %s Failure that does not leak the API message', async (status, kind) => {
      fake.on('GET /agents', { status, json: { error: { code: 'x', message: `${CANARY} secret detail` } } });
      const error = expectFailure(await list(), kind);
      const leaked = JSON.stringify([error.message, error.stack, String((error as { cause?: unknown }).cause), (error as { cause?: unknown }).cause]);
      expect(leaked).not.toContain(CANARY);
    });
  });

  describe('abort', () => {
    it('rejects promptly with the abort reason while the API delays', async () => {
      fake.on('GET /agents', { json: apiAgents, delayMs: 5000 });
      const controller = new AbortController();
      const started = Date.now();
      const pending = list(client(), controller.signal);
      await new Promise((r) => setTimeout(r, 50));
      controller.abort();
      const out = await pending;
      expect(out).toMatchObject({ ok: false, error: { name: 'AbortError' } });
      expect(Date.now() - started).toBeLessThan(2000);
    });

    it('an already aborted signal sends nothing', async () => {
      fake.on('GET /agents', { json: apiAgents });
      const out = await list(client(), AbortSignal.abort());
      expect(out).toMatchObject({ ok: false, error: { name: 'AbortError' } });
      expect(fake.requests).toHaveLength(0);
    });
  });
});
