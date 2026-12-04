import type { ServerResponse } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServerFactory } from '../../src/composition.js';
import { DevDigestApi } from '../../src/api/client.js';
import { ALLOWED_REQUESTS, normalize, violations } from '../support/allowlist.js';
import { FakeApi, type Scripted } from '../fake-api.js';
import { apiAgents, SECURITY_ID } from '../fixtures/agents.js';
import { apiConventions, apiPulls, apiRepos, apiReview, apiRun } from '../fixtures/reads.js';
import { call, closeSessions, connect, ERAS, singleText, type Era, type ToolResult } from '../support/protocol.js';

const NOT_IMPLEMENTED =
  'get_blast_radius is not implemented yet. No impact data was computed; do not treat this as no impact. Continue with run_agent_on_pr or get_findings.';

interface ToolCalls {
  readonly valid: Record<string, unknown>;
  readonly invalid: Record<string, unknown>;
  /** The API reads of a successful valid call, in order, each with the answer that lets the call go on. */
  readonly reads: readonly (readonly [route: string, success: Scripted])[];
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
    reads: [['GET /agents', { json: apiAgents }]],
    unreachable: ['./scripts/dev.sh', 'No run was started'],
    onInvalid: (result, requests) => {
      expect(result.isError ?? false).toBe(false);
      expect(result.structuredContent).toMatchObject({ total: apiAgents.length });
      expect(requests).toEqual(['GET /agents']);
    },
  },
  // With `agent`, so that the valid call sends every read the tool may send.
  get_findings: {
    valid: { repo: 'acme/payments-api', pr: 482, agent: SECURITY_ID },
    invalid: { repo: 7, pr: 482 },
    reads: [
      ['GET /agents', { json: apiAgents }],
      ['GET /repos', { json: apiRepos }],
      ['GET /repos/:id/pulls', { json: apiPulls }],
      ['GET /pulls/:id/runs', { json: [apiRun] }],
      ['GET /pulls/:id/reviews', { json: [apiReview] }],
    ],
    unreachable: ['./scripts/dev.sh', 'No run was started'],
    onInvalid: (result, requests) => {
      expect(result.isError).toBe(true);
      expect(result).not.toHaveProperty('structuredContent');
      expect(singleText(result)).toContain('repo');
      expect(requests).toEqual([]);
    },
  },
  get_conventions: {
    valid: { repo: 'acme/payments-api' },
    invalid: { repo: 7 },
    reads: [
      ['GET /repos', { json: apiRepos }],
      ['GET /repos/:id/conventions', { json: apiConventions }],
    ],
    unreachable: ['./scripts/dev.sh', 'No run was started'],
    onInvalid: (result, requests) => {
      expect(result.isError).toBe(true);
      expect(result).not.toHaveProperty('structuredContent');
      expect(singleText(result)).toContain('repo');
      expect(requests).toEqual([]);
    },
  },
  // It calls no API, so an unreachable one changes nothing.
  get_blast_radius: {
    valid: { repo: 'acme/payments-api', pr: 482 },
    invalid: { repo: 7, pr: 'x' },
    reads: [],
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
/**
 * The tools that only read, which the matrix below covers. `run_agent_on_pr`
 * polls and writes, so run-agent-on-pr-allowlist.test.ts covers it.
 */
const TOOLS = Object.keys(CALLS);

/**
 * What one read of a tool answers in each failing scenario. Success is each
 * read's own answer, and `refused` is handled separately.
 */
const API_FAILURES: [string, Scripted][] = [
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

/** A fake on which every read of the tool succeeds. */
async function succeeding(tool: string): Promise<FakeApi> {
  const fake = await newFake();
  for (const [route, success] of CALLS[tool]!.reads) fake.on(route, success);
  return fake;
}

/**
 * Where a scenario is scripted: each read of the tool in turn, which is then the
 * last request of a call. A tool without reads is given a route it must not call.
 */
function readPoints(tool: string): { route: string; sent: number }[] {
  const { reads } = CALLS[tool]!;
  if (reads.length === 0) return [{ route: 'GET /agents', sent: 0 }];
  return reads.map(([route], index) => ({ route, sent: index + 1 }));
}

/**
 * Reads that one call may spare another through the pull id cache. Which of
 * parallel calls finds the cache filled depends on timing.
 */
const CACHED_READS: Readonly<Record<string, readonly string[]>> = {
  get_findings: ['GET /repos', 'GET /repos/:id/pulls'],
};
const PARALLEL = 5;

/**
 * The reads of parallel calls that each get as far as `routes`: exactly those
 * routes, each once per call. A cached read is sent at least once and at most
 * once per call, unless `failed` is such a read, so that nothing can be cached.
 */
function expectParallelReads(tool: string, fake: FakeApi, routes: readonly string[], failed?: string): void {
  const cached = CACHED_READS[tool] ?? [];
  const cacheable = failed === undefined || !cached.includes(failed);
  const sent = fake.requests.map(normalize);
  expect([...new Set(sent)].sort()).toEqual([...routes].sort());
  for (const route of routes) {
    const count = sent.filter((one) => one === route).length;
    if (cacheable && cached.includes(route)) {
      expect(count, route).toBeGreaterThanOrEqual(1);
      expect(count, route).toBeLessThanOrEqual(PARALLEL);
    } else {
      expect(count, route).toBe(PARALLEL);
    }
  }
}

const settle = (p: Promise<unknown>) => p.then(() => undefined, () => undefined);
const expectedRequests = (tool: string) => ALLOWED_REQUESTS[tool]!.length;
const attributed = (tool: string, calls: number, fake: FakeApi) => violations(tool, calls, fake.requests);

describe('the allowlist table', () => {
  it.each(ERAS)('has a row for exactly the tools that tools/list returns (%s)', async (era) => {
    const fake = await newFake();
    const { client } = await connect(era, createServerFactory({ apiUrl: fake.url }));
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual(Object.keys(ALLOWED_REQUESTS).sort());
    expect([...Object.keys(CALLS), 'run_agent_on_pr'].sort()).toEqual(names);
    for (const name of TOOLS) expect(CALLS[name]!.reads.map(([route]) => route), name).toEqual(ALLOWED_REQUESTS[name]);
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

    const post = (body: string) => req('POST', `/pulls/${SECURITY_ID}/review`, { body });
    const agentOnly = JSON.stringify({ agentId: SECURITY_ID });
    expect(violations('run_agent_on_pr', 1, [post(agentOnly)])).toEqual([]);
    for (const body of ['', JSON.stringify({ agentId: SECURITY_ID, all: true }), '{"all":true}']) {
      expect(violations('run_agent_on_pr', 1, [post(body)]), body).toHaveLength(1);
    }
    expect(violations('run_agent_on_pr', 1, [post(agentOnly), post(agentOnly)])).toHaveLength(1);
    expect(violations('run_agent_on_pr', 1, [req('GET', '/agents', { body: agentOnly })])).toHaveLength(1);
    expect(violations('get_findings', 1, [post(agentOnly)]).length).toBeGreaterThan(0);
  });
});

describe.each(ERAS)('requests caused by each tool over the %s protocol', (era: Era) => {
  describe.each(TOOLS)('%s', (tool) => {
    const { valid, invalid, unreachable, onInvalid } = CALLS[tool]!;
    const run = async (fake: FakeApi, args: Record<string, unknown>, signal?: AbortSignal) => {
      const { client } = await connect(era, createServerFactory({ apiUrl: fake.url }));
      return settle(client.callTool({ name: tool, arguments: args }, signal ? { signal } : undefined));
    };

    it('API outcome: success', async () => {
      const fake = await succeeding(tool);
      await run(fake, valid);
      expect(attributed(tool, 1, fake)).toEqual([]);
      expect(fake.requests).toHaveLength(expectedRequests(tool)); // no retries, no extra reads
    });

    describe.each(readPoints(tool))('on $route', ({ route, sent }) => {
      it.each(API_FAILURES)('API outcome: %s', async (_name, scripted) => {
        const fake = (await succeeding(tool)).on(route, scripted);
        await run(fake, valid);
        expect(attributed(tool, 1, fake)).toEqual([]);
        expect(fake.requests).toHaveLength(sent); // no retries, nothing after the failed read
      });

      it('cancellation mid-request', async () => {
        const fake = (await succeeding(tool)).on(route, { json: [], delayMs: 5000 });
        const controller = new AbortController();
        const pending = run(fake, valid, controller.signal);
        if (sent > 0) await vi.waitFor(() => expect(fake.requests).toHaveLength(sent), { timeout: 2000 });
        controller.abort();
        await pending;
        expect(attributed(tool, 1, fake)).toEqual([]);
        expect(fake.requests).toHaveLength(sent);
      });

      it('5 parallel calls, API 500', async () => {
        const fake = (await succeeding(tool)).on(route, { status: 500, json: {} });
        const { client } = await connect(era, createServerFactory({ apiUrl: fake.url }));
        await Promise.all(Array.from({ length: PARALLEL }, () => settle(client.callTool({ name: tool, arguments: valid }))));
        expect(attributed(tool, PARALLEL, fake)).toEqual([]);
        expectParallelReads(tool, fake, ALLOWED_REQUESTS[tool]!.slice(0, sent), route);
      });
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
      const fake = await succeeding(tool);
      const result = await call(await connect(era, createServerFactory({ apiUrl: fake.url })), tool, invalid);
      onInvalid(result, fake.requests.map((r) => `${r.method} ${r.path}`));
      expect(attributed(tool, 1, fake)).toEqual([]);
    });

    it('5 parallel calls, API success', async () => {
      const fake = await succeeding(tool);
      const { client } = await connect(era, createServerFactory({ apiUrl: fake.url }));
      await Promise.all(Array.from({ length: PARALLEL }, () => settle(client.callTool({ name: tool, arguments: valid }))));
      expect(attributed(tool, PARALLEL, fake)).toEqual([]);
      expectParallelReads(tool, fake, ALLOWED_REQUESTS[tool]!);
    });
  });

  it('get_findings cancelled during the wait has sent only its reads', async () => {
    const { valid, reads } = CALLS.get_findings!;
    const fake = (await succeeding('get_findings'))
      .on('GET /pulls/:id/runs', { json: [{ ...apiRun, status: 'running' }] })
      .on('GET /pulls/:id/reviews', { json: [] });
    const { client } = await connect(era, createServerFactory({ apiUrl: fake.url }));
    const controller = new AbortController();
    let settled = false;
    const pending = settle(
      client.callTool({ name: 'get_findings', arguments: { ...valid, run_id: apiRun.run_id } }, { signal: controller.signal }),
    ).finally(() => (settled = true));
    await vi.waitFor(() => expect(fake.requests).toHaveLength(reads.length), { timeout: 2000 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(settled, 'the call was not waiting').toBe(false);
    controller.abort();
    await pending;
    expect(attributed('get_findings', 1, fake)).toEqual([]);
    expect(fake.requests).toHaveLength(reads.length);
  });

  const EVERY_READ = TOOLS.flatMap((tool) =>
    (ALLOWED_REQUESTS[tool] ?? []).map((route, index) => ({ tool, route, sent: index + 1 })),
  );

  it.each(EVERY_READ)(
    'aborting $tool through the client closes the API-side $route within 2 s',
    async ({ tool, route, sent }) => {
      let closedBeforeAnswer = false;
      const fake = (await succeeding(tool)).on(route, {
        handler: (_req, res: ServerResponse) => {
          res.on('close', () => { closedBeforeAnswer = !res.writableFinished; });
        },
      });
      const { client } = await connect(era, createServerFactory({ apiUrl: fake.url }));
      const controller = new AbortController();
      const pending = settle(
        client.callTool({ name: tool, arguments: CALLS[tool]!.valid }, { signal: controller.signal }),
      );
      await vi.waitFor(() => expect(fake.requests).toHaveLength(sent), { timeout: 2000 });
      expect(closedBeforeAnswer).toBe(false);
      controller.abort();
      await vi.waitFor(() => expect(closedBeforeAnswer).toBe(true), { timeout: 2000 });
      await pending;
    },
  );
});

describe('the adapter alone', () => {
  it('sends exactly one request per call even on 500', async () => {
    const fake = (await newFake()).on('GET /agents', { status: 500, json: {} });
    await settle(new DevDigestApi(fake.url).listAgents(new AbortController().signal));
    expect(fake.requests).toHaveLength(1);
  });
});
