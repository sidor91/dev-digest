import type { ServerResponse } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServerFactory } from '../../src/composition.js';
import { DevDigestApi } from '../../src/api/client.js';
import { ALLOWED_REQUESTS, violations } from '../support/allowlist.js';
import { FakeApi, type Scripted } from '../fake-api.js';
import { apiAgents } from '../fixtures/agents.js';
import { call, closeSessions, connect, ERAS, singleText, type Era, type ToolResult } from '../support/protocol.js';

const NOT_IMPLEMENTED =
  'get_blast_radius is not implemented yet. No impact data was computed; do not treat this as no impact. Continue with run_agent_on_pr or get_findings.';

interface ToolCalls {
  readonly valid: Record<string, unknown>;
  readonly invalid: Record<string, unknown>;
  /** What a valid call must say when nothing listens on the API port. */
  readonly unreachable: readonly string[];
  /** What a call with the `invalid` arguments must answer, and which requests it may send. */
  readonly onInvalid: (result: ToolResult, requests: readonly string[]) => void;
}

/** Arguments that are valid for each tool, ones that are not, and what must come of them. */
const CALLS: Record<string, ToolCalls> = {
  // It declares no input, so an unknown argument is ignored and the call goes ahead.
  list_agents: {
    valid: {},
    invalid: { unexpected: 'x'.repeat(10) },
    unreachable: ['./scripts/dev.sh', 'No run was started'],
    onInvalid: (result, requests) => {
      expect(result.isError ?? false).toBe(false);
      expect(result.structuredContent).toMatchObject({ total: apiAgents.length });
      expect(requests).toEqual(['GET /agents']);
    },
  },
  // It calls no API, so an unreachable one changes nothing.
  get_blast_radius: {
    valid: { repo: 'acme/payments-api', pr: 482 },
    invalid: { repo: 7, pr: 'x' },
    unreachable: [NOT_IMPLEMENTED],
    onInvalid: (result, requests) => {
      expect(result.isError).toBe(true);
      expect(result).not.toHaveProperty('structuredContent');
      const text = singleText(result);
      expect(text).toContain('repo');
      expect(text).toContain('pr:');
      expect(text).not.toContain(NOT_IMPLEMENTED);
      expect(requests).toEqual([]);
    },
  },
};
const TOOLS = Object.keys(ALLOWED_REQUESTS);

/** What GET /agents answers in each scenario. `refused` is handled separately. */
const API_OUTCOMES: [string, Scripted][] = [
  ['success', { json: apiAgents }],
  ['wrong shape', { json: [{ id: 1 }] }],
  ['HTML', { body: '<html>nope</html>', headers: { 'content-type': 'text/html' } }],
  ['broken JSON', { body: '[{"id":' }],
  ['301 to another path', { status: 301, headers: { location: '/elsewhere' } }],
  ['403', { status: 403, json: { error: { code: 'forbidden', message: 'no' } } }],
  ['404', { status: 404, json: { error: { code: 'not_found', message: 'no' } } }],
  ['429', { status: 429, json: { error: { code: 'rate_limited', message: 'slow' } } }],
  ['500', { status: 500, json: { error: { code: 'internal', message: 'boom' } } }],
  ['socket destroyed', {
    handler: (_req, res) => {
      res.writeHead(200, { 'content-length': '5000' });
      res.write('[{');
      setTimeout(() => res.destroy(), 10);
    },
  }],
];

const fakes: FakeApi[] = [];
async function newFake(): Promise<FakeApi> {
  const fake = new FakeApi();
  // A valid answer on the redirect target, so that following a redirect shows up as a request.
  fake.on('GET /elsewhere', { json: apiAgents });
  fakes.push(await fake.start());
  return fake;
}
afterEach(async () => {
  await closeSessions();
  await Promise.all(fakes.splice(0).map((f) => f.close()));
});

const settle = (p: Promise<unknown>) => p.then(() => undefined, () => undefined);
const expectedRequests = (tool: string) => ALLOWED_REQUESTS[tool]!.length;
const attributed = (tool: string, calls: number, fake: FakeApi) => violations(tool, calls, fake.requests);

describe('the allowlist table', () => {
  it.each(ERAS)('has a row for exactly the tools that tools/list returns (%s)', async (era) => {
    const fake = await newFake();
    const { client } = await connect(era, createServerFactory({ apiUrl: fake.url }));
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual(Object.keys(ALLOWED_REQUESTS).sort());
    expect(Object.keys(CALLS).sort()).toEqual(names);
  });

  it('flags what it must (self-check of the checker)', () => {
    const req = (method: string, path: string, extra: object = {}) => ({ method, path, headers: {}, body: '', ...extra });
    expect(violations('list_agents', 1, [req('GET', '/agents')])).toEqual([]);
    expect(violations('list_agents', 1, [req('GET', '/repos')])).toHaveLength(1);
    expect(violations('list_agents', 1, [req('POST', '/agents')]).length).toBeGreaterThan(0);
    expect(violations('list_agents', 1, [req('GET', '/agents?x=1')]).length).toBeGreaterThan(0);
    expect(violations('list_agents', 1, [req('GET', '/agents', { body: 'x' })])).toHaveLength(1);
    expect(violations('list_agents', 1, [req('GET', '/agents', { headers: { origin: 'x' } })])).toHaveLength(1);
    expect(violations('get_blast_radius', 1, [req('GET', '/agents')])).toHaveLength(1);
    expect(violations('third_tool', 1, [])).toHaveLength(1);
  });
});

describe.each(ERAS)('requests caused by each tool over the %s protocol', (era: Era) => {
  describe.each(TOOLS)('%s', (tool) => {
    const { valid, invalid, unreachable, onInvalid } = CALLS[tool]!;
    const run = async (fake: FakeApi, args: Record<string, unknown>, signal?: AbortSignal) => {
      const { client } = await connect(era, createServerFactory({ apiUrl: fake.url }));
      return settle(client.callTool({ name: tool, arguments: args }, signal ? { signal } : undefined));
    };

    it.each(API_OUTCOMES)('API outcome: %s', async (_name, scripted) => {
      const fake = (await newFake()).on('GET /agents', scripted);
      await run(fake, valid);
      expect(attributed(tool, 1, fake)).toEqual([]);
      expect(fake.requests).toHaveLength(expectedRequests(tool)); // no retries, no extra reads
    });

    it('API outcome: connection refused', async () => {
      const dead = await newFake();
      const url = dead.url;
      await dead.close();
      const result = await call(await connect(era, createServerFactory({ apiUrl: url })), tool, valid);
      expect(result.isError).toBe(true);
      expect(result).not.toHaveProperty('structuredContent');
      const text = singleText(result);
      for (const part of unreachable) expect(text).toContain(part);
    });

    it('invalid input', async () => {
      const fake = (await newFake()).on('GET /agents', { json: apiAgents });
      const result = await call(await connect(era, createServerFactory({ apiUrl: fake.url })), tool, invalid);
      onInvalid(result, fake.requests.map((r) => `${r.method} ${r.path}`));
      expect(attributed(tool, 1, fake)).toEqual([]);
    });

    it('cancellation mid-request', async () => {
      const fake = (await newFake()).on('GET /agents', { json: apiAgents, delayMs: 5000 });
      const controller = new AbortController();
      const pending = run(fake, valid, controller.signal);
      if (expectedRequests(tool) > 0) await vi.waitFor(() => expect(fake.requests).toHaveLength(1), { timeout: 2000 });
      controller.abort();
      await pending;
      expect(attributed(tool, 1, fake)).toEqual([]);
      expect(fake.requests).toHaveLength(expectedRequests(tool));
    });

    it.each([['success', { json: apiAgents }], ['500', { status: 500, json: {} }]] as [string, Scripted][])(
      '5 parallel calls, API %s',
      async (_name, scripted) => {
        const fake = (await newFake()).on('GET /agents', scripted);
        const { client } = await connect(era, createServerFactory({ apiUrl: fake.url }));
        await Promise.all(Array.from({ length: 5 }, () => settle(client.callTool({ name: tool, arguments: valid }))));
        expect(attributed(tool, 5, fake)).toEqual([]);
        expect(fake.requests).toHaveLength(5 * expectedRequests(tool));
      },
    );
  });

  it('aborting through the client closes the API-side request within 2 s', async () => {
    let closedBeforeAnswer = false;
    const fake = (await newFake()).on('GET /agents', {
      handler: (_req, res: ServerResponse) => {
        res.on('close', () => { closedBeforeAnswer = !res.writableFinished; });
      },
    });
    const { client } = await connect(era, createServerFactory({ apiUrl: fake.url }));
    const controller = new AbortController();
    const pending = settle(client.callTool({ name: 'list_agents', arguments: {} }, { signal: controller.signal }));
    await vi.waitFor(() => expect(fake.requests).toHaveLength(1), { timeout: 2000 });
    expect(closedBeforeAnswer).toBe(false);
    controller.abort();
    await vi.waitFor(() => expect(closedBeforeAnswer).toBe(true), { timeout: 2000 });
    await pending;
  });
});

describe('the adapter alone', () => {
  it('sends exactly one request per call even on 500', async () => {
    const fake = (await newFake()).on('GET /agents', { status: 500, json: {} });
    await settle(new DevDigestApi(fake.url).listAgents(new AbortController().signal));
    expect(fake.requests).toHaveLength(1);
  });
});
