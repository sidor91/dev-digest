import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeApi, type Scripted } from '../fake-api.js';
import { cleanupAll, DIST_ENTRY, RawServer, startNode, tempDir } from '../support/stdio.js';

const fakes: FakeApi[] = [];
async function fake(route: string, scripted: Scripted): Promise<FakeApi> {
  const f = new FakeApi().on(route, scripted);
  fakes.push(await f.start());
  return f;
}
afterEach(async () => {
  cleanupAll();
  await Promise.all(fakes.splice(0).map((f) => f.close()));
});

const API_500: Scripted = { status: 500, json: { error: { code: 'x', message: 'boom' } } };
const hangs = (state: { closed: boolean }): Scripted => ({
  handler: (_req, res) => void res.on('close', () => (state.closed = !res.writableFinished)),
});

describe('stderr and stdin edge cases', () => {
  it('keeps serving when the client closes its end of stderr', async () => {
    const api = await fake('GET /agents', API_500);
    const server = startNode({ DEVDIGEST_API_URL: api.url });
    await server.initialize();
    server.child.stderr.destroy();
    for (let i = 0; i < 3; i++) {
      const res = await server.callTool('list_agents');
      expect(res.result.isError, `call ${i + 1}`).toBe(true);
    }
    expect(server.exit, 'server died').toBeUndefined();
    server.child.stdin.end();
    expect(await server.waitForExit()).toMatchObject({ code: 0, signal: null });
    server.expectCleanStdout();
  });

  it('reports valid JSON that is not JSON-RPC by error name only and keeps serving', async () => {
    const api = await fake('GET /agents', { json: [] });
    const server = startNode({ DEVDIGEST_API_URL: api.url });
    server.send({ foo: 'CANARY-payload' });
    await server.initialize();
    expect((await server.request('tools/list')).result.tools).toHaveLength(5);
    expect(server.stderr).toMatch(/^devdigest-mcp: transport error \(\w+\)\n$/);
    expect(server.stderr).not.toContain('CANARY');
    expect(server.stdout).not.toContain('CANARY');
    server.expectCleanStdout();
  });
});

describe('shutdown while a call is in flight', () => {
  const stops: [string, (s: RawServer) => void][] = [
    ['EOF on stdin', (s) => void s.child.stdin.end()],
    ['SIGTERM', (s) => void s.child.kill('SIGTERM')],
    ['SIGINT', (s) => void s.child.kill('SIGINT')],
  ];
  it.each(stops)('%s: exit code 0, no signal, clean stdout, API request closed', async (_name, stop) => {
    const state = { closed: false };
    const api = await fake('GET /agents', hangs(state));
    const server = startNode({ DEVDIGEST_API_URL: api.url });
    await server.initialize();
    server.send({ jsonrpc: '2.0', id: 99, method: 'tools/call', params: { name: 'list_agents', arguments: {} } });
    expect(await server.until(() => api.requests.length === 1)).toBe(true);
    stop(server);
    expect(await server.waitForExit()).toEqual({ code: 0, signal: null });
    expect(await server.until(() => state.closed, 2000), 'API-side request stayed open').toBe(true);
    server.expectCleanStdout();
  });

  it.each(stops.slice(1))('%s while idle: exit code 0, no signal', async (_name, stop) => {
    const api = await fake('GET /agents', { json: [] });
    const server = startNode({ DEVDIGEST_API_URL: api.url });
    await server.initialize();
    stop(server);
    expect(await server.waitForExit()).toEqual({ code: 0, signal: null });
    server.expectCleanStdout();
  });
});

describe('configuration comes from the environment only', () => {
  it('uses the default URL without DEVDIGEST_API_URL, ignores .env, and reads no other variable', async () => {
    const decoy = await fake('GET /agents', { json: [] });
    // Stands in for port 3001, which is never contacted. It drops the connection, so the
    // call fails without a log line (printing one makes Node read FORCE_COLOR).
    const sink = await fake('GET /agents', { handler: (req) => void req.socket.destroy() });
    const cwd = tempDir();
    const dir = tempDir('preload');
    const log = join(dir, 'log.jsonl');
    writeFileSync(join(cwd, '.env'), `DEVDIGEST_API_URL=${decoy.url}\n`);
    // Records where each TCP connection was meant to go and sends it to the sink instead,
    // whichever HTTP client opens it. Records the environment keys that code under dist/ reads.
    writeFileSync(join(dir, 'preload.mjs'), `
      import { appendFileSync } from 'node:fs';
      import net from 'node:net';
      const log = process.env.PRELOAD_LOG;
      const sinkPort = Number(process.env.PRELOAD_SINK_PORT);
      const note = (o) => appendFileSync(log, JSON.stringify(o) + '\\n');
      const connect = net.Socket.prototype.connect;
      net.Socket.prototype.connect = function (...args) {
        // net.createConnection passes its already normalised [options, callback] pair.
        const options = Array.isArray(args[0]) ? args[0][0] : args[0];
        note({ connect: options.host + ':' + options.port });
        options.port = sinkPort;
        return connect.apply(this, args);
      };
      const real = process.env;
      process.env = new Proxy(real, { get(t, k, r) {
        if (typeof k === 'string' && new Error().stack.includes('/dist/')) note({ env: k });
        return Reflect.get(t, k, r);
      } });
    `);
    const server = new RawServer(process.execPath, ['--import', join(dir, 'preload.mjs'), DIST_ENTRY], {
      cwd, env: { PRELOAD_LOG: log, PRELOAD_SINK_PORT: new URL(sink.url).port },
    });
    await server.initialize();
    const res = await server.callTool('list_agents');
    expect(res.result.isError).toBe(true);
    const entries = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, string>) : [];
    expect(entries.filter((e) => e.connect).map((e) => e.connect)).toEqual(['127.0.0.1:3001']);
    expect(sink.requests.map((r) => `${r.method} http://${r.headers.host}${r.path}`)).toEqual([
      'GET http://127.0.0.1:3001/agents',
    ]);
    expect([...new Set(entries.filter((e) => e.env).map((e) => e.env))].sort()).toEqual([
      'DEVDIGEST_API_URL',
      'DEVDIGEST_MCP_WAIT_SECONDS',
    ]);
    expect(decoy.requests).toEqual([]);
  });
});
