import { describe, expect, it, vi } from 'vitest';
import { FakeApi } from '../fake-api.js';
import { apiAgents } from '../fixtures/agents.js';
import { ADAPTER_REQUESTS } from '../support/allowlist.js';

/**
 * Only `run_agent_on_pr` may write. A type that hides the write is not enough:
 * what a tool is handed must not be able to write at run time either.
 */
const given = vi.hoisted(() => ({ deps: [] as object[] }));
// Records what the real server factory is given, otherwise unchanged.
vi.mock('../../src/server.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/server.js')>();
  return {
    createServer: (deps: Parameters<typeof original.createServer>[0]) => {
      given.deps.push(deps);
      return original.createServer(deps);
    },
  };
});

const { createServerFactory } = await import('../../src/composition.js');

const READS: readonly string[] = Object.entries(ADAPTER_REQUESTS)
  .filter(([, request]) => request.startsWith('GET '))
  .map(([name]) => name);

/** Every member a holder of `value` can reach, own or inherited. */
function membersOf(value: object): string[] {
  const names = new Set<string>();
  for (let at: object | null = value; at !== null && at !== Object.prototype; at = Object.getPrototypeOf(at)) {
    for (const key of Reflect.ownKeys(at)) if (key !== 'constructor') names.add(String(key));
  }
  return [...names];
}

/** The ports of one server built by the real composition. */
function portsFor(apiUrl: string): Record<string, any> {
  given.deps.length = 0;
  createServerFactory({ apiUrl })();
  expect(given.deps).toHaveLength(1);
  return given.deps[0] as Record<string, any>;
}

describe('what createServer is given', () => {
  it('has an agents port that cannot start a review', () => {
    const { agents } = portsFor('http://127.0.0.1:1');
    expect(membersOf(agents)).toContain('listAgents');
    expect('startReview' in agents).toBe(false);
    expect(agents.startReview).toBeUndefined();
  });

  it('has no port with a member other than a read operation', () => {
    const ports = Object.entries(portsFor('http://127.0.0.1:1'));
    expect(ports.length).toBeGreaterThan(0);
    for (const [name, port] of ports) {
      const members = membersOf(port);
      expect(members.filter((member) => !READS.includes(member)), `${name} has other members`).toEqual([]);
      // A field holding another object could lead back to the whole adapter.
      for (const member of members) expect(typeof port[member], `${name}.${member}`).toBe('function');
    }
  });

  it('is the same for every server of one factory', () => {
    given.deps.length = 0;
    const factory = createServerFactory({ apiUrl: 'http://127.0.0.1:1' });
    factory();
    factory();
    expect(given.deps).toHaveLength(2);
    for (const deps of given.deps) expect('startReview' in (deps as { agents: object }).agents).toBe(false);
  });

  it('has an agents port that still reads the API', async () => {
    const fake = await new FakeApi().on('GET /agents', { json: apiAgents }).start();
    try {
      const { agents } = portsFor(fake.url);
      await expect(agents.listAgents(new AbortController().signal)).resolves.toHaveLength(apiAgents.length);
      expect(fake.requests.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /agents']);
    } finally {
      await fake.close();
    }
  });
});
