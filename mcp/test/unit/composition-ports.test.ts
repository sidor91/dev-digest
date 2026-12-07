import { afterEach, describe, expect, it, vi } from 'vitest';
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

/** Long-lived state and settings among the deps. They are not ports to the API. */
const STATE: readonly string[] = ['pullIds', 'ledger', 'clock', 'waitSeconds'];

/** Every member a holder of `value` can reach, own or inherited. */
function membersOf(value: object): string[] {
  const names = new Set<string>();
  for (let at: object | null = value; at !== null && at !== Object.prototype; at = Object.getPrototypeOf(at)) {
    for (const key of Reflect.ownKeys(at)) if (key !== 'constructor') names.add(String(key));
  }
  return [...names];
}

/** The deps that are API ports: not state, and not the bound use case of the one tool that writes. */
const portsAmong = (deps: Record<string, any>): [string, any][] =>
  Object.entries(deps).filter(([name, value]) => !STATE.includes(name) && typeof value !== 'function');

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
    const ports = portsAmong(portsFor('http://127.0.0.1:1'));
    expect(ports.length).toBeGreaterThan(0);
    for (const [name, port] of ports) {
      const members = membersOf(port);
      expect(members.filter((member) => !READS.includes(member)), `${name} has other members`).toEqual([]);
      // A field holding another object could lead back to the whole adapter.
      for (const member of members) expect(typeof port[member], `${name}.${member}`).toBe('function');
    }
  });

  it('has exactly the read ports of the tools, none with getPull or startReview', () => {
    const deps = portsFor('http://127.0.0.1:1');
    const ports = portsAmong(deps).map(([name]) => name);
    expect(ports.sort()).toEqual(['agents', 'blast', 'conventions', 'history', 'pulls', 'repositories']);
    expect(membersOf(deps.pulls)).toEqual(['listPulls']);
    expect(membersOf(deps.history).sort()).toEqual(['listReviews', 'listRuns']);
  });

  // The bound `runAgentOnPull`: the only way from a server to the write.
  it('has one bound function for the run tool, with nothing reachable through it', () => {
    const deps = portsFor('http://127.0.0.1:1');
    const functions = Object.entries(deps).filter(([, value]) => typeof value === 'function');
    expect(functions.map(([name]) => name), 'functions among the deps').toHaveLength(1);
    const [, run] = functions[0] as [string, object];
    expect(Reflect.ownKeys(run).map(String).filter((key) => !['length', 'name', 'prototype'].includes(key))).toEqual([]);
  });

  it('is given no dep that has the starter or the single pull request read', () => {
    const deps = portsFor('http://127.0.0.1:1');
    for (const [name, value] of Object.entries(deps)) {
      expect(name).not.toMatch(/starter|startReview/i);
      if (typeof value !== 'object') continue;
      const members = membersOf(value);
      expect(members, name).not.toContain('startReview');
      expect(members, name).not.toContain('starter');
      expect(members, name).not.toContain('getPull');
    }
  });

  // The read tool marks deliveries and needs nothing else of what the run tool remembers.
  it('is given a ledger on which only a delivery can be marked', () => {
    const { ledger } = portsFor('http://127.0.0.1:1');
    expect(membersOf(ledger)).toEqual(['markDelivered']);
    expect(typeof ledger.markDelivered).toBe('function');
  });

  it('has a pull id cache, a clock and the default wait beside the ports', () => {
    const { pullIds, clock, waitSeconds } = portsFor('http://127.0.0.1:1');
    expect(pullIds).toBeInstanceOf(Map);
    expect(pullIds.size).toBe(0);
    expect(membersOf(clock).sort()).toEqual(['now', 'sleep']);
    expect(typeof clock.now()).toBe('number');
    expect(typeof clock.sleep).toBe('function');
    expect(waitSeconds).toBe(100);
  });

  it('is the same for every server of one factory', () => {
    given.deps.length = 0;
    const factory = createServerFactory({ apiUrl: 'http://127.0.0.1:1' });
    factory();
    factory();
    expect(given.deps).toHaveLength(2);
    for (const deps of given.deps) expect('startReview' in (deps as { agents: object }).agents).toBe(false);
  });

  it('takes the wait it is given', () => {
    given.deps.length = 0;
    createServerFactory({ apiUrl: 'http://127.0.0.1:1', waitSeconds: 42 })();
    expect((given.deps[0] as { waitSeconds: number }).waitSeconds).toBe(42);
  });

  it('shares one pull id cache between the servers of a factory, and not between factories', () => {
    given.deps.length = 0;
    const factory = createServerFactory({ apiUrl: 'http://127.0.0.1:1' });
    factory();
    factory();
    createServerFactory({ apiUrl: 'http://127.0.0.1:1' })();
    const [first, second, other] = given.deps as { pullIds: unknown }[];
    expect(second!.pullIds).toBe(first!.pullIds);
    expect(other!.pullIds).not.toBe(first!.pullIds);
  });

  it('shares one run ledger between the servers of a factory, and not between factories', () => {
    given.deps.length = 0;
    const factory = createServerFactory({ apiUrl: 'http://127.0.0.1:1' });
    factory();
    factory();
    createServerFactory({ apiUrl: 'http://127.0.0.1:1' })();
    const [first, second, other] = given.deps as { ledger: unknown }[];
    expect(first!.ledger).toBeDefined();
    expect(second!.ledger).toBe(first!.ledger);
    expect(other!.ledger).not.toBe(first!.ledger);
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

describe('the clock that createServer is given', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** The real clock, with the timers of the process under control. */
  function clockAndSignal() {
    const { clock } = portsFor('http://127.0.0.1:1');
    vi.useFakeTimers();
    return { clock, controller: new AbortController() };
  }
  /** Whether the promise has resolved, without waiting for it. */
  const watch = (promise: Promise<void>) => {
    const state = { resolved: false };
    void promise.then(() => (state.resolved = true), () => undefined);
    return state;
  };

  it('resolves a sleep after its time and leaves no timer', async () => {
    const { clock, controller } = clockAndSignal();
    const state = watch(clock.sleep(3000, controller.signal));
    await vi.advanceTimersByTimeAsync(2999);
    expect(state.resolved).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(state.resolved).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects a sleep when its signal aborts, and clears the timer', async () => {
    const { clock, controller } = clockAndSignal();
    const sleeping = clock.sleep(60_000, controller.signal);
    expect(vi.getTimerCount()).toBe(1);
    controller.abort();
    await expect(sleeping).rejects.toBeDefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects at once for a signal that has aborted, without a timer', async () => {
    const { clock, controller } = clockAndSignal();
    controller.abort();
    await expect(clock.sleep(60_000, controller.signal)).rejects.toBeDefined();
    expect(vi.getTimerCount()).toBe(0);
  });
});
