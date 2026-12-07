import { format } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { WITHHELD_TEXT } from '../../src/application/secret-filter.js';
import { createServerFactory } from '../../src/composition.js';
import { FakeApi } from '../fake-api.js';
import { securityReviewer, type ApiAgent } from '../fixtures/agents.js';
import { call, closeSessions, connect, ERAS } from '../support/protocol.js';
import { bytesOf, expectNoTrace, limited, MAX_BYTES, payloadOf } from '../support/results.js';
import { SECRETS } from '../support/secrets.js';

const STUDIO = 'Open DevDigest Studio for the rest.';
const NO_ENABLED = 'Create or enable an agent in DevDigest Studio, then call list_agents again.';

const id = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
const agent = (i: number, over: Partial<ApiAgent> = {}): ApiAgent => ({
  ...securityReviewer,
  id: id(i),
  name: `Agent ${String(i).padStart(3, '0')}`,
  description: 'Reviews code.',
  ...over,
});
const agents = (count: number, over: Partial<ApiAgent> = {}) => Array.from({ length: count }, (_, i) => agent(i, over));
const item = (a: ApiAgent) => ({
  id: a.id,
  name: a.name,
  description: limited(a.description, 200),
  model: a.model,
  enabled: a.enabled,
  avg_cost_usd: a.stats_7d.avg_cost_usd,
});

let fake: FakeApi;
let log: MockInstance<typeof console.error>;
beforeEach(async () => {
  fake = await new FakeApi().start();
  log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await closeSessions();
  await fake.close();
});

describe.each(ERAS)('list_agents limits over the %s protocol', (era) => {
  async function list(body: ApiAgent[]) {
    fake.on('GET /agents', { json: body });
    const result = await call(await connect(era, createServerFactory({ apiUrl: fake.url })), 'list_agents');
    return { result, payload: payloadOf(result) };
  }

  it('shows at most 50 agents, enabled first, and says where the rest is', async () => {
    // The disabled agents sort first by name, so only the enabled flag can put them last.
    const off = agents(5, { enabled: false });
    const on = Array.from({ length: 55 }, (_, i) => agent(i + 100));
    const { payload } = await list([...off, ...[...on].reverse()]);
    expect(payload.agents).toStrictEqual(on.slice(0, 50).map(item));
    expect(payload).toMatchObject({ total: 60, omitted: 10, next: STUDIO });
  });

  it('omits nothing at exactly 50', async () => {
    const { payload } = await list(agents(50));
    expect(payload.agents).toHaveLength(50);
    expect(payload).toMatchObject({ total: 50, omitted: 0 });
    expect(payload).not.toHaveProperty('next');
  });

  it('keeps the no-enabled-agent sentence next to the Studio one', async () => {
    const { payload } = await list(agents(51, { enabled: false }));
    expect(payload).toMatchObject({ total: 51, omitted: 1 });
    expect(payload.next).toContain(NO_ENABLED);
    expect(payload.next).toContain(STUDIO);
  });

  it.each(['a', 'ж', '\u{1F600}'])('keeps a description of 200 %s and cuts one more', async (unit) => {
    const { payload } = await list([
      agent(1, { description: unit.repeat(200) }),
      agent(2, { description: unit.repeat(201) }),
    ]);
    expect(payload.agents.map((a: any) => a.description)).toEqual([unit.repeat(200), `${unit.repeat(199)}…`]);
  });

  it.each(['ж', '\u{1F600}'])('stays within 16 000 bytes by leaving out whole agents (%s)', async (unit) => {
    const body = agents(50, { description: unit.repeat(300) });
    const { payload } = await list(body);
    const count = payload.agents.length as number;
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThan(50);
    expect(payload).toMatchObject({ total: 50, omitted: 50 - count, next: STUDIO });
    expect(payload.agents).toStrictEqual(body.slice(0, count).map(item));
    const oneMore = { ...payload, agents: body.slice(0, count + 1).map(item), omitted: payload.omitted - 1 };
    expect(bytesOf(oneMore), 'one more agent would have fitted').toBeGreaterThan(MAX_BYTES);
  });

  it.each(Object.entries(SECRETS))('replaces a name or description that holds a secret (%s)', async (_kind, secret) => {
    const { result, payload } = await list([
      agent(1, { name: `Agent ${secret.text}` }),
      agent(2, { description: `Uses ${secret.text} to log in.` }),
    ]);
    const byId = (n: number) => payload.agents.find((a: any) => a.id === id(n));
    expect(byId(1)).toStrictEqual(item(agent(1, { name: WITHHELD_TEXT })));
    expect(byId(2)).toStrictEqual(item(agent(2, { description: WITHHELD_TEXT })));
    expectNoTrace(result, secret);
    expectNoTrace(log.mock.calls.map((args) => format(...args)).join('\n'), secret);
  });

  it.each([
    ['far beyond the limit', 100_000],
    ['across the limit', 180],
  ])('checks the whole field, with the secret %s', async (_name, padding) => {
    const hidden = `${'a'.repeat(padding)} ${SECRETS.github.text}`;
    const { result, payload } = await list([agent(1, { description: hidden, name: hidden })]);
    expect(payload.agents).toStrictEqual([item(agent(1, { name: WITHHELD_TEXT, description: WITHHELD_TEXT }))]);
    expectNoTrace(result, SECRETS.github);
    expectNoTrace(log.mock.calls.map((args) => format(...args)).join('\n'), SECRETS.github);
  });

  it.each(Object.entries(SECRETS))('replaces a model or id that holds a secret (%s)', async (_kind, secret) => {
    const { result, payload } = await list([
      agent(1, { model: `vendor/${secret.text}` }),
      agent(2, { id: `agent ${secret.text}` }),
      agent(3),
    ]);
    expect(payload.agents).toStrictEqual([
      item(agent(1, { model: WITHHELD_TEXT })),
      item(agent(2, { id: WITHHELD_TEXT })),
      item(agent(3)),
    ]);
    expectNoTrace(result, secret);
    expectNoTrace(log.mock.calls.map((args) => format(...args)).join('\n'), secret);
  });

  it('checks the whole model and id', async () => {
    const hidden = `${'a'.repeat(100_000)} ${SECRETS.github.text}`;
    const { result, payload } = await list([agent(1, { id: hidden, model: hidden })]);
    expect(payload.agents).toStrictEqual([item(agent(1, { id: WITHHELD_TEXT, model: WITHHELD_TEXT }))]);
    expectNoTrace(result, SECRETS.github);
  });

  it('passes ordinary models and ids unchanged', async () => {
    const body = [
      agent(1, { id: 'agent-7', model: 'openrouter/deepseek/deepseek-v4-flash' }),
      agent(2, { model: 'claude-sonnet-4-5' }),
      agent(3, { model: 'ft:gpt-4.1:acme:task-scheduling-and-retry-model:abc123' }),
    ];
    expect((await list(body)).payload.agents).toStrictEqual(body.map(item));
  });

  it('leaks nothing from an agent that is not shown', async () => {
    const body = [...agents(50), agent(999, { name: 'zz', description: SECRETS.anthropic.text })];
    const { result, payload } = await list(body);
    expect(payload).toMatchObject({ total: 51, omitted: 1 });
    expectNoTrace(result, SECRETS.anthropic);
    expect(log).not.toHaveBeenCalled();
  });
});
