import { afterEach, describe, expect, it, vi } from 'vitest';
import { Failure, type FailureKind } from '../../src/application/failures.js';
import type { AgentDirectory, AgentRecord } from '../../src/application/ports.js';
import { createServer } from '../../src/server.js';
import { call, closeSessions, connect, ERAS, singleText, type Era } from '../support/protocol.js';
import { agentsOnly } from '../support/deps.js';

const CANARY = 'CANARY-internal-detail';
// Every kind is covered by failures.test.ts and unit/failure-result.test.ts.
const TEXT: Record<Extract<FailureKind, 'unavailable' | 'incompatible' | 'internal'>, string> = {
  unavailable:
    'DevDigest is not reachable. No run was started. Start it with ./scripts/dev.sh in the DevDigest checkout, then call the tool again.',
  incompatible:
    'The API returned a response this server does not understand. Another service may be using its address, or the versions do not match. Check DEVDIGEST_API_URL and rebuild mcp/ in the DevDigest checkout, then call the tool again.',
  internal:
    'The call failed because of an internal error. Ask the user to check the DevDigest API log and the stderr log of this MCP server before calling the tool again.',
};

const rec = (id: string, name: string): AgentRecord => ({ id, name, description: '', model: 'm', enabled: true, avgCostUsd: null });
const port = (impl: (signal: AbortSignal) => Promise<readonly AgentRecord[]>): AgentDirectory => ({ listAgents: impl });

afterEach(async () => {
  vi.restoreAllMocks();
  await closeSessions();
});

async function listed(era: Era, agents: AgentDirectory) {
  const session = await connect(era, () => createServer(agentsOnly(agents)));
  return call(session, 'list_agents');
}
const names = (r: { structuredContent?: unknown }) => (r.structuredContent as { agents: { name: string }[] }).agents.map((a) => a.name);
const ids = (r: { structuredContent?: unknown }) => (r.structuredContent as { agents: { id: string }[] }).agents.map((a) => a.id);

describe.each(ERAS)('list_agents ordering, %s', (era) => {
  it('sorts by name before id, even when the ids point the other way', async () => {
    const r = await listed(era, port(async () => [rec('1', 'Zed'), rec('2', 'Alpha')]));
    expect(names(r)).toEqual(['Alpha', 'Zed']);
  });

  it('sorts by code point, not by locale', async () => {
    const r = await listed(era, port(async () => [rec('1', 'é'), rec('2', 'a'), rec('3', 'Z'), rec('4', 'B')]));
    expect(names(r)).toEqual(['B', 'Z', 'a', 'é']);
  });

  it('sorts by code point, not by UTF-16 unit (U+FF21 before U+1F600)', async () => {
    const r = await listed(era, port(async () => [rec('1', '\u{1F600}'), rec('2', 'Ａ')]));
    expect(names(r)).toEqual(['Ａ', '\u{1F600}']);
  });

  it('breaks name ties by code point order of the id', async () => {
    const r = await listed(era, port(async () => [rec('\u{1F600}', 'Same'), rec('Ａ', 'Same'), rec('B', 'Same'), rec('a', 'Same')]));
    expect(ids(r)).toEqual(['B', 'a', 'Ａ', '\u{1F600}']);
  });

  it('does not mutate the array the port returned', async () => {
    const returned = [rec('2', 'Zed'), rec('1', 'Alpha')];
    const before = returned.map((a) => a.id);
    await listed(era, port(async () => returned));
    expect(returned.map((a) => a.id)).toEqual(before);
    const frozen = Object.freeze([rec('2', 'Zed'), rec('1', 'Alpha')]);
    expect(names(await listed(era, port(async () => frozen)))).toEqual(['Alpha', 'Zed']);
  });
});

describe.each(ERAS)('list_agents error texts and stderr, %s', (era) => {
  const spy = () => vi.spyOn(console, 'error').mockImplementation(() => undefined);

  it.each(['unavailable', 'incompatible', 'internal'] as const)('%s has its exact text', async (kind) => {
    spy();
    const r = await listed(era, port(() => Promise.reject(new Failure(kind))));
    expect(r.isError).toBe(true);
    expect(singleText(r)).toBe(TEXT[kind]);
  });

  it('an unexpected Error is logged once by name only and answered with the internal text', async () => {
    const log = spy();
    const r = await listed(era, port(() => Promise.reject(new TypeError(`${CANARY} secret`))));
    expect(singleText(r)).toBe(TEXT.internal);
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0]!.join(' '))).toMatch(/^devdigest-mcp: internal error \(TypeError\)$/);
    expect(JSON.stringify(log.mock.calls)).not.toContain(CANARY);
  });

  it('a non-Error rejection is logged once without its value', async () => {
    const log = spy();
    await listed(era, port(() => Promise.reject(CANARY)));
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log.mock.calls)).not.toContain(CANARY);
  });

  it("Failure('internal') is logged once", async () => {
    const log = spy();
    await listed(era, port(() => Promise.reject(new Failure('internal'))));
    expect(log).toHaveBeenCalledTimes(1);
  });

  it.each<FailureKind>(['unavailable', 'incompatible'])("Failure('%s') logs nothing", async (kind) => {
    const log = spy();
    await listed(era, port(() => Promise.reject(new Failure(kind))));
    expect(log).not.toHaveBeenCalled();
  });

  it('an aborted request logs nothing, whatever the port rejects with', async () => {
    const log = spy();
    let settled = false;
    let entered = false;
    const agents = port((signal) => new Promise((_, reject) => {
      entered = true;
      signal.addEventListener('abort', () => { settled = true; reject(new Error(CANARY)); }, { once: true });
    }));
    const session = await connect(era, () => createServer(agentsOnly(agents)));
    const controller = new AbortController();
    const pending = session.client.callTool({ name: 'list_agents', arguments: {} }, { signal: controller.signal }).catch(() => undefined);
    await vi.waitFor(() => expect(entered).toBe(true), { timeout: 2000 });
    controller.abort();
    await vi.waitFor(() => expect(settled).toBe(true), { timeout: 2000 });
    await pending;
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    expect(log).not.toHaveBeenCalled();
  });
});
