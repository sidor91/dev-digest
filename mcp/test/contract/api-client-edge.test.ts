import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DevDigestApi } from '../../src/api/client.js';
import { Failure } from '../../src/application/failures.js';
import { FakeApi } from '../fake-api.js';
import { apiAgents, securityReviewer } from '../fixtures/agents.js';
import { closeSessions } from '../support/protocol.js';

const CANARY = 'CANARY-abort-reason';
let fake: FakeApi;
beforeEach(async () => {
  fake = await new FakeApi().start();
});
afterEach(async () => {
  await closeSessions();
  await fake.close();
});

const settle = <T>(p: Promise<T>) => p.then((value) => ({ value, error: undefined as unknown }), (error: unknown) => ({ value: undefined, error }));
const list = (signal = new AbortController().signal) => settle(new DevDigestApi(fake.url).listAgents(signal));
const serialized = (e: unknown) => JSON.stringify([String(e), (e as Error).message, (e as Error).stack, (e as { cause?: unknown }).cause]);

describe('aborting with a custom reason', () => {
  it.each([
    ['a string', () => `${CANARY} as text`],
    ['an Error', () => new Error(`${CANARY} in an error`)],
  ])('%s while the API delays rejects with a plain AbortError', async (_name, reason) => {
    fake.on('GET /agents', { json: apiAgents, delayMs: 5000 });
    const controller = new AbortController();
    const pending = list(controller.signal);
    await vi.waitFor(() => expect(fake.requests).toHaveLength(1), { timeout: 2000 });
    controller.abort(reason());
    const { error } = await pending;
    expect(error).toMatchObject({ name: 'AbortError' });
    expect(serialized(error)).not.toContain(CANARY);
  });

  it('an already aborted signal with a custom reason sends nothing and leaks nothing', async () => {
    const { error } = await list(AbortSignal.abort(new Error(CANARY)));
    expect(error).toMatchObject({ name: 'AbortError' });
    expect(serialized(error)).not.toContain(CANARY);
    expect(fake.requests).toHaveLength(0);
  });
});

describe('failures carry no cause', () => {
  it('connection refused', async () => {
    const dead = await new FakeApi().start();
    const url = dead.url;
    await dead.close();
    const { error } = await settle(new DevDigestApi(url).listAgents(new AbortController().signal));
    expect(error).toBeInstanceOf(Failure);
    expect(error).toHaveProperty('kind', 'unavailable');
    expect((error as Error).cause).toBeUndefined();
  });

  it('a body that fails mid-read', async () => {
    fake.on('GET /agents', {
      handler: (_req, res) => {
        res.writeHead(200, { 'content-length': '5000' });
        res.write('[{');
        setTimeout(() => res.destroy(), 10);
      },
    });
    const { error } = await list();
    expect(error).toHaveProperty('kind', 'unavailable');
    expect((error as Error).cause).toBeUndefined();
  });
});

describe('request discipline', () => {
  it('does not cache: a second call sees changed data', async () => {
    const api = new DevDigestApi(fake.url);
    fake.on('GET /agents', { json: [securityReviewer] });
    expect(await api.listAgents(new AbortController().signal)).toHaveLength(1);
    fake.on('GET /agents', { json: [{ ...securityReviewer, name: 'Renamed' }, apiAgents[1]] });
    const second = await api.listAgents(new AbortController().signal);
    expect(second.map((a) => a.name)).toEqual(['Renamed', 'Legacy Reviewer']);
    expect(fake.requests).toHaveLength(2);
  });

  it('does not retry a connection destroyed before any response', async () => {
    fake.on('GET /agents', { handler: (req) => req.socket.destroy() });
    const { error } = await list();
    expect(error).toHaveProperty('kind', 'unavailable');
    expect(fake.requests).toHaveLength(1);
  });

  it('releases the connection of a non-2xx answer with an endless body', async () => {
    let closed = false;
    fake.on('GET /agents', {
      handler: (_req, res) => {
        res.on('close', () => (closed = true));
        res.writeHead(500, { 'content-type': 'text/plain' });
        const timer = setInterval(() => res.write('x'.repeat(1024)), 5);
        res.on('close', () => clearInterval(timer));
      },
    });
    const { error } = await list();
    expect(error).toHaveProperty('kind', 'internal');
    await vi.waitFor(() => expect(closed).toBe(true), { timeout: 2000 });
  });

  it.each([300, 303, 304])('%i is incompatible and not followed', async (status) => {
    fake.on('GET /agents', { status, headers: { location: '/elsewhere' } });
    fake.on('GET /elsewhere', { json: apiAgents });
    const { error } = await list();
    expect(error).toHaveProperty('kind', 'incompatible');
    expect(fake.requests.map((r) => r.path)).toEqual(['/agents']);
  });
});
