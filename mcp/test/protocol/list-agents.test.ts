import type { McpServer } from '@modelcontextprotocol/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServerFactory } from '../../src/composition.js';
import { Failure, type FailureKind } from '../../src/application/failures.js';
import type { AgentDirectory, AgentRecord } from '../../src/application/ports.js';
import { createServer } from '../../src/server.js';
import { FakeApi } from '../fake-api.js';
import { apiAgents, PROMPT_CANARY, SCHEMA_CANARY } from '../fixtures/agents.js';
import { call, closeSessions, connect, ERAS, getTool, singleText, type Era, type Session } from '../support/protocol.js';
import { agentsOnly } from '../support/deps.js';

const DESCRIPTION = 'List reviewer agents configured in DevDigest. Call first to get the `agent` id for run_agent_on_pr.';
const COST_NOTE = 'avg_cost_usd: average of priced runs in 7 days; null means unknown.';
const NEXT_EMPTY = 'Create or enable an agent in DevDigest Studio, then call list_agents again.';
const CANARY = 'CANARY-port-error';

/** Port stub: records each call and the signal it received. */
class StubAgents implements AgentDirectory {
  readonly signals: AbortSignal[] = [];
  constructor(private readonly impl: (signal: AbortSignal) => Promise<readonly AgentRecord[]>) {}
  listAgents(signal: AbortSignal): Promise<readonly AgentRecord[]> {
    this.signals.push(signal);
    return this.impl(signal);
  }
}
const returning = (agents: readonly AgentRecord[]) => new StubAgents(async () => agents);
const failing = (error: unknown) => new StubAgents(() => Promise.reject(error));

const rec = (id: string, name: string, enabled = true, avgCostUsd: number | null = null): AgentRecord => ({
  id, name, description: `${name} description`, model: 'm', enabled, avgCostUsd,
});
const wire = (a: AgentRecord) => ({
  id: a.id, name: a.name, description: a.description, model: a.model, enabled: a.enabled, avg_cost_usd: a.avgCostUsd,
});

afterEach(closeSessions);
const open = (era: Era, agents: AgentDirectory): Promise<Session> => connect(era, () => createServer(agentsOnly(agents)));
async function listWith(era: Era, agents: AgentDirectory) {
  const result = await call(await open(era, agents), 'list_agents');
  const text = singleText(result);
  return { result, text, payload: result.structuredContent as Record<string, unknown> };
}

/** Every object key at any depth. */
function keysDeep(value: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((v) => keysDeep(v, into));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) (into.add(k), keysDeep(v, into));
  }
  return into;
}

describe.each(ERAS)('list_agents over the %s protocol', (era) => {
  describe('tools/list', () => {
    it('declares the exact description, annotations and input schema', async () => {
      const tool = await getTool(await open(era, returning([])), 'list_agents');
      expect(tool.description).toBe(DESCRIPTION);
      expect(tool.annotations).toStrictEqual({
        readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false,
      });
      expect(tool.inputSchema.type).toBe('object');
      expect(Object.keys((tool.inputSchema.properties as object | undefined) ?? {})).toEqual([]);
      expect(tool).not.toHaveProperty('outputSchema');
    });
  });

  describe('success', () => {
    it('returns identical compact JSON text and structured content', async () => {
      const a = rec('id-1', 'Alpha', true, 0.5);
      const { result, text, payload } = await listWith(era, returning([a]));
      expect(result.isError ?? false).toBe(false);
      expect(text).toBe(JSON.stringify(payload));
      expect(payload).toStrictEqual({ agents: [wire(a)], total: 1, omitted: 0, cost_note: COST_NOTE });
      expect(Object.keys(JSON.parse(text))).toEqual(['agents', 'total', 'omitted', 'cost_note']);
      expect(Object.keys(JSON.parse(text).agents[0])).toEqual(['id', 'name', 'description', 'model', 'enabled', 'avg_cost_usd']);
    });

    it('lists enabled agents first, then by name, then by id, whatever the port order', async () => {
      const expected = [
        rec('a-2', 'Alpha'), rec('a-9', 'Alpha'), rec('b-1', 'Beta'), rec('z-1', 'Zeta'),
        rec('c-1', 'Alpha', false), rec('c-2', 'Gamma', false),
      ];
      const orders = [
        [...expected].reverse(),
        [expected[4]!, expected[3]!, expected[1]!, expected[5]!, expected[0]!, expected[2]!],
      ];
      for (const order of orders) {
        const { payload } = await listWith(era, returning(order));
        expect(payload.agents).toStrictEqual(expected.map(wire));
        expect(payload.total).toBe(6);
      }
    });

    it('keeps agents that share a name', async () => {
      const { payload } = await listWith(era, returning([rec('id-b', 'Same'), rec('id-a', 'Same')]));
      expect((payload.agents as { id: string }[]).map((a) => a.id)).toEqual(['id-a', 'id-b']);
    });

    it('rounds the cost to six decimals and keeps null and zero', async () => {
      const { payload } = await listWith(era, returning([
        rec('a', 'A', true, 0.000250049), rec('b', 'B', true, 0.1234567), rec('c', 'C', true, null), rec('d', 'D', true, 0),
      ]));
      expect((payload.agents as { avg_cost_usd: number | null }[]).map((a) => a.avg_cost_usd)).toEqual([0.00025, 0.123457, null, 0]);
    });

    it('has no next hint when an enabled agent exists', async () => {
      const { payload } = await listWith(era, returning([rec('a', 'A', false), rec('b', 'B', true)]));
      expect(payload).not.toHaveProperty('next');
    });

    it('with no agents succeeds with a next hint', async () => {
      const { result, text, payload } = await listWith(era, returning([]));
      expect(result.isError ?? false).toBe(false);
      expect(payload).toStrictEqual({ agents: [], total: 0, omitted: 0, cost_note: COST_NOTE, next: NEXT_EMPTY });
      expect(Object.keys(JSON.parse(text))).toEqual(['agents', 'total', 'omitted', 'cost_note', 'next']);
      expect(text).toBe(JSON.stringify(payload));
    });

    it('with only disabled agents lists them and adds the next hint', async () => {
      const off = [rec('a', 'A', false), rec('b', 'B', false)];
      const { result, payload } = await listWith(era, returning(off));
      expect(result.isError ?? false).toBe(false);
      expect(payload).toStrictEqual({ agents: off.map(wire), total: 2, omitted: 0, cost_note: COST_NOTE, next: NEXT_EMPTY });
    });
  });

  describe('errors', () => {
    async function failure(error: unknown) {
      const { result, text } = await (async () => {
        const r = await call(await open(era, failing(error)), 'list_agents');
        return { result: r, text: singleText(r) };
      })();
      expect(result.isError).toBe(true);
      expect(result).not.toHaveProperty('structuredContent');
      expect(text.length).toBeGreaterThan(0);
      expect(text.length).toBeLessThanOrEqual(600);
      expect(text).not.toContain(CANARY);
      expect(text).not.toMatch(/\n\s+at \S/);
      return text;
    }

    it('unavailable says how to start DevDigest and that nothing was started', async () => {
      const text = await failure(new Failure('unavailable'));
      expect(text).toContain('./scripts/dev.sh');
      expect(text).toContain('No run was started.');
    });

    it('incompatible points at DEVDIGEST_API_URL and a rebuild of mcp/', async () => {
      const text = await failure(new Failure('incompatible'));
      expect(text).toContain('DEVDIGEST_API_URL');
      expect(text).toContain('mcp/');
    });

    it('an internal failure and an unexpected Error share one generic text', async () => {
      const internal = await failure(new Failure('internal'));
      const plain = await failure(new Error(`${CANARY} database exploded`));
      expect(plain).toBe(internal);
      expect(internal).not.toContain('./scripts/dev.sh');
      expect(internal).not.toContain('DEVDIGEST_API_URL');
    });

    it.each<FailureKind>(['unavailable', 'incompatible', 'internal'])('a %s failure sends no structured content', async (kind) => {
      await failure(new Failure(kind));
    });
  });

  describe('cancellation', () => {
    it('aborts the port signal when the client cancels the call', async () => {
      const port = new StubAgents((signal) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }));
      const s = await open(era, port);
      await getTool(s, 'list_agents');
      const controller = new AbortController();
      const pending = s.client.callTool({ name: 'list_agents', arguments: {} }, { signal: controller.signal }).catch(() => undefined);
      await vi.waitFor(() => expect(port.signals).toHaveLength(1), { timeout: 2000 });
      expect(port.signals[0]!.aborted).toBe(false);
      controller.abort();
      await pending;
      await vi.waitFor(() => expect(port.signals[0]!.aborted).toBe(true), { timeout: 2000 });
    });
  });

  describe('end to end with the HTTP adapter', () => {
    it('reaches the API once and exposes only the six fields', async () => {
      const fake = await new FakeApi().on('GET /agents', { json: apiAgents }).start();
      try {
        const factory: () => McpServer = createServerFactory({ apiUrl: fake.url });
        const result = await call(await connect(era, factory), 'list_agents');
        const text = singleText(result);
        expect(result.isError ?? false).toBe(false);
        expect(fake.requests.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /agents']);
        const names = (result.structuredContent as { agents: { name: string; enabled: boolean }[] }).agents.map((a) => [a.name, a.enabled]);
        expect(names).toEqual([['Security Reviewer', true], ['Security Reviewer', true], ['Legacy Reviewer', false]]);
        // Canaries must not appear anywhere in the serialized result (the SDK may add _meta).
        const everything = JSON.stringify(result);
        for (const canary of [PROMPT_CANARY, SCHEMA_CANARY]) expect(everything).not.toContain(canary);
        // The payload itself has exactly the allowed keys, at every depth.
        const allowed = ['agents', 'total', 'omitted', 'cost_note', 'id', 'name', 'description', 'model', 'enabled', 'avg_cost_usd'];
        expect(keysDeep(result.structuredContent)).toEqual(new Set(allowed));
        expect(keysDeep(JSON.parse(text))).toEqual(new Set(allowed));
        expect(text).toBe(JSON.stringify(result.structuredContent));
      } finally {
        await fake.close();
      }
    });
  });
});
