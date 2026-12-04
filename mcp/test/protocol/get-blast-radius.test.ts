import { afterEach, describe, expect, it } from 'vitest';
import { createServerFactory } from '../../src/composition.js';
import type { AgentDirectory } from '../../src/application/ports.js';
import { createServer } from '../../src/server.js';
import { FakeApi } from '../fake-api.js';
import { call, closeSessions, connect, ERAS, getTool, singleText } from '../support/protocol.js';
import { agentsOnly } from '../support/deps.js';

const DESCRIPTION = 'Not implemented yet. Will return the impact map of a pull request.';
const NOT_IMPLEMENTED =
  'get_blast_radius is not implemented yet. No impact data was computed; do not treat this as no impact. Continue with run_agent_on_pr or get_findings.';

afterEach(closeSessions);

/** A port that must never be used by this tool. */
const untouchedPort = () => {
  const calls: AbortSignal[] = [];
  const agents: AgentDirectory = { listAgents: async (signal) => (calls.push(signal), []) };
  return { agents, calls };
};

describe.each(ERAS)('get_blast_radius over the %s protocol', (era) => {
  it('declares the stub description, annotations and a flat repo and pr schema', async () => {
    const tool = await getTool(await connect(era, () => createServer(agentsOnly(untouchedPort().agents))), 'get_blast_radius');
    expect(tool.description).toBe(DESCRIPTION);
    expect(tool.annotations).toStrictEqual({
      readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false,
    });
    expect(tool.inputSchema.type).toBe('object');
    const properties = tool.inputSchema.properties as Record<string, Record<string, unknown>>;
    expect(Object.keys(properties).sort()).toEqual(['pr', 'repo']);
    expect(properties.repo).toMatchObject({ type: 'string', maxLength: 200 });
    expect(properties.pr).toMatchObject({ type: 'integer' });
    const positive = properties.pr!.exclusiveMinimum === 0 || properties.pr!.minimum === 1;
    expect(positive, 'pr must be a positive integer').toBe(true);
    expect([...(tool.inputSchema.required as string[])].sort()).toEqual(['pr', 'repo']);
    for (const p of Object.values(properties)) expect(['string', 'integer']).toContain(p.type);
    expect(tool).not.toHaveProperty('outputSchema');
  });

  it('is registered last, and run_agent_on_pr is absent so far', async () => {
    const s = await connect(era, () => createServer(agentsOnly(untouchedPort().agents)));
    const { tools } = await s.client.listTools().catch(() => ({ tools: [] }));
    expect(tools.map((t) => t.name)).toEqual(['list_agents', 'run_agent_on_pr', 'get_findings', 'get_conventions', 'get_blast_radius']);
  });

  describe('calls', () => {
    it.each([
      ['a normal call', 'acme/payments-api', 482],
      ['an unchecked repo format', 'not even a repo', 1],
      ['a repo at the limit', 'x'.repeat(200), 9007199254740991],
    ])('%s returns the not-implemented error and nothing else', async (_name, repo, pr) => {
      const { agents, calls } = untouchedPort();
      const result = await call(await connect(era, () => createServer(agentsOnly(agents))), 'get_blast_radius', { repo, pr });
      expect(result.isError).toBe(true);
      expect(singleText(result)).toBe(NOT_IMPLEMENTED);
      expect(result).not.toHaveProperty('structuredContent');
      expect(calls).toHaveLength(0);
    });

    it('sends no HTTP request through the real composition', async () => {
      const fake = await new FakeApi().on('GET /agents', { json: [] }).start();
      try {
        const result = await call(await connect(era, createServerFactory({ apiUrl: fake.url })), 'get_blast_radius', {
          repo: 'acme/payments-api', pr: 482,
        });
        expect(singleText(result)).toBe(NOT_IMPLEMENTED);
        expect(fake.requests).toEqual([]);
      } finally {
        await fake.close();
      }
    });
  });

  describe('schema violations', () => {
    it.each([
      ['repo missing', { pr: 1 }, 'repo'],
      ['pr is a string', { repo: 'a/b', pr: '1' }, 'pr'],
      ['pr is 0', { repo: 'a/b', pr: 0 }, 'pr'],
      ['pr is 1.5', { repo: 'a/b', pr: 1.5 }, 'pr'],
      ['repo is 201 characters', { repo: 'x'.repeat(201), pr: 1 }, 'repo'],
    ])('%s is a readable tool error naming the field', async (_name, args, field) => {
      const { agents, calls } = untouchedPort();
      const fake = await new FakeApi().start();
      try {
        const [direct, composed] = [
          await call(await connect(era, () => createServer(agentsOnly(agents))), 'get_blast_radius', args),
          await call(await connect(era, createServerFactory({ apiUrl: fake.url })), 'get_blast_radius', args),
        ];
        for (const result of [direct, composed]) {
          expect(result.isError).toBe(true);
          expect(result).not.toHaveProperty('structuredContent');
          expect(singleText(result)).toContain(field);
          expect(singleText(result)).not.toBe(NOT_IMPLEMENTED);
        }
        expect(calls).toHaveLength(0);
        expect(fake.requests).toEqual([]);
      } finally {
        await fake.close();
      }
    });
  });
});
