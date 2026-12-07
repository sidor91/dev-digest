/**
 * `run_agent_on_pr` through the built command over stdio, with a foreign working
 * directory and only the environment each test gives (plan T6, criteria C1, C14
 * and C21). The clock is the real one: a done run is seen on its first poll,
 * 3 s after the POST.
 */
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterEach, describe, expect, it } from 'vitest';
import type { FakeApi } from '../fake-api.js';
import { SECURITY_ID } from '../fixtures/agents.js';
import { ARGS, requestsOf } from '../fixtures/history.js';
import { violations } from '../support/allowlist.js';
import { liveRuns } from '../support/live-runs.js';
import { NEW_RUN, postsOf } from '../support/run-agent.js';
import { cleanupAll, DIST_ENTRY, type RawServer, startNode, tempDir } from '../support/stdio.js';

const NAMES = ['list_agents', 'run_agent_on_pr', 'get_findings', 'get_conventions', 'get_blast_radius'];
const RUN_ARGS = { ...ARGS, agent: SECURITY_ID };

const fakes: FakeApi[] = [];
const clients: Client[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close().catch(() => undefined)));
  cleanupAll();
  await Promise.all(fakes.splice(0).map((f) => f.close()));
});
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function live() {
  const made = await liveRuns();
  fakes.push(made.fake);
  return made;
}

async function started(url: string): Promise<RawServer> {
  const server = startNode({ DEVDIGEST_API_URL: url });
  await server.initialize();
  return server;
}

async function expectFiveTools(server: RawServer) {
  const { result } = await server.request('tools/list');
  expect(result.tools.map((tool: { name: string }) => tool.name)).toEqual(NAMES);
}

const posts = (fake: FakeApi) => postsOf(requestsOf(fake)).length;

/** Sends a run call with the id 90 and does not wait for its answer. */
function sendRun(server: RawServer): void {
  server.send({ jsonrpc: '2.0', id: 90, method: 'tools/call', params: { name: 'run_agent_on_pr', arguments: RUN_ARGS } });
}

describe('run_agent_on_pr through the built command', () => {
  it('runs a review over a legacy handshake, with one POST, clean stdout and empty stderr', { timeout: 15_000 }, async () => {
    const { fake, state } = await live();
    state.status = 'done';
    const server = await started(fake.url);
    await expectFiveTools(server);
    const { result } = await server.callTool('run_agent_on_pr', RUN_ARGS);
    expect(result.isError ?? false).toBe(false);
    expect(result.structuredContent).toMatchObject({ status: 'done', run_id: NEW_RUN, reuse: 'none' });
    expect(violations('run_agent_on_pr', 1, fake.requests)).toEqual([]);
    expect(posts(fake)).toBe(1);
    server.expectCleanStdout();
    expect(server.stderr).toBe('');
  });

  it('lists and runs it in the modern era', { timeout: 15_000 }, async () => {
    const { fake, state } = await live();
    state.status = 'done';
    const transport = new StdioClientTransport({
      command: process.execPath, args: [DIST_ENTRY], cwd: tempDir(), env: { DEVDIGEST_API_URL: fake.url }, stderr: 'pipe',
    });
    const client = new Client({ name: 'stdio-test', version: '0' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });
    clients.push(client);
    await client.connect(transport);
    expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(NAMES);
    const result = await client.callTool({ name: 'run_agent_on_pr', arguments: RUN_ARGS });
    expect(result.structuredContent).toMatchObject({ status: 'done', run_id: NEW_RUN });
    expect(posts(fake)).toBe(1);
  });

  it('gives the result after a cancelled call, and get_findings after a restart, with one POST in all', async () => {
    const { fake, state, listed } = await live();
    const server = await started(fake.url);
    await expectFiveTools(server);
    sendRun(server);
    expect(await server.until(() => listed() === 1)).toBe(true);
    await pause(100);
    server.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 90 } });
    await pause(200);
    state.status = 'done';

    const again = await server.callTool('run_agent_on_pr', RUN_ARGS);
    expect(again.result.structuredContent).toMatchObject({ status: 'done', run_id: NEW_RUN, reuse: 'recovered' });
    server.expectCleanStdout();
    server.child.stdin.end();
    expect(await server.waitForExit()).toMatchObject({ code: 0 });

    const restarted = await started(fake.url);
    const read = await restarted.callTool('get_findings', { ...ARGS, run_id: NEW_RUN });
    expect(read.result.structuredContent).toMatchObject({ status: 'done', run_id: NEW_RUN });
    expect(posts(fake), 'paid runs').toBe(1);
  });

  it('exits 0 on EOF while a call waits for its run, and sends nothing more', async () => {
    const { fake, listed } = await live();
    const server = await started(fake.url);
    await expectFiveTools(server);
    sendRun(server);
    expect(await server.until(() => listed() === 1)).toBe(true);
    await pause(100);
    const sent = fake.requests.length;
    server.child.stdin.end();
    expect(await server.waitForExit()).toMatchObject({ code: 0 });
    expect(fake.requests).toHaveLength(sent);
    server.expectCleanStdout();
  });
});
