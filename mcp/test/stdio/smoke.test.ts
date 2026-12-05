import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeApi } from '../fake-api.js';
import { apiAgents } from '../fixtures/agents.js';
import { apiBlastRadius, apiPulls, apiRepos, PULL_ID, REPO_ID } from '../fixtures/reads.js';
import { cleanupAll, DIST_ENTRY, PKG_DIR, RawServer, startNode, tempDir } from '../support/stdio.js';

const fakes: FakeApi[] = [];
const clients: Client[] = [];
async function fake(...routes: [string, Parameters<FakeApi['on']>[1]][]): Promise<FakeApi> {
  const f = new FakeApi();
  for (const [route, scripted] of routes) f.on(route, scripted);
  fakes.push(await f.start());
  return f;
}
// The blast radius reads too, which only `converse` calls.
const agentsFake = () =>
  fake(
    ['GET /agents', { json: apiAgents }],
    ['GET /repos', { json: apiRepos }],
    [`GET /repos/${REPO_ID}/pulls`, { json: apiPulls }],
    [`GET /pulls/${PULL_ID}/blast`, { json: apiBlastRadius }],
  );
afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close().catch(() => undefined)));
  cleanupAll();
  await Promise.all(fakes.splice(0).map((f) => f.close()));
});

const text = (res: Record<string, any>): string => res.result.content[0].text;

/** Runs the whole legacy conversation against a started server. */
async function converse(server: RawServer, api: FakeApi): Promise<void> {
  const init = await server.initialize();
  expect(init.result.serverInfo.name).toBe('devdigest-mcp');
  expect(init.result.instructions).toBeTruthy();
  const list = await server.request('tools/list');
  expect(list.result.tools.map((t: { name: string }) => t.name)).toEqual(['list_agents', 'run_agent_on_pr', 'get_findings', 'get_conventions', 'get_blast_radius']);
  const agents = await server.callTool('list_agents');
  expect(agents.result.isError ?? false).toBe(false);
  expect(agents.result.structuredContent.agents.map((a: { id: string }) => a.id)).toHaveLength(apiAgents.length);
  expect(text(agents)).toBe(JSON.stringify(agents.result.structuredContent));
  expect(api.requests.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /agents']);
  const blast = await server.callTool('get_blast_radius', { repo: 'acme/payments-api', pr: 482 });
  expect(blast.result.isError ?? false).toBe(false);
  expect(text(blast).startsWith(apiBlastRadius.summary)).toBe(true);
  expect(api.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
    'GET /agents', 'GET /repos', `GET /repos/${REPO_ID}/pulls`, `GET /pulls/${PULL_ID}/blast`,
  ]);
}

describe('the built command over stdio', () => {
  it('serves a raw legacy handshake with clean stdout and empty stderr', async () => {
    const api = await agentsFake();
    const server = startNode({ DEVDIGEST_API_URL: api.url });
    await converse(server, api);
    server.expectCleanStdout();
    expect(server.stderr).toBe('');
  });

  describe.each([['legacy', undefined], ['modern', '2026-07-28']] as const)('through the SDK client, %s era', (era, pin) => {
    it('negotiates the era and lists agents', async () => {
      const api = await agentsFake();
      const transport = new StdioClientTransport({
        command: process.execPath, args: [DIST_ENTRY], cwd: tempDir(), env: { DEVDIGEST_API_URL: api.url }, stderr: 'pipe',
      });
      const client = new Client({ name: 'stdio-test', version: '0' }, pin ? { versionNegotiation: { mode: { pin } } } : {});
      clients.push(client);
      const connected = await Promise.race([
        client.connect(transport).then(() => true, () => false),
        new Promise<boolean>((r) => setTimeout(() => r(false), 5000)),
      ]);
      expect(connected, 'client could not connect to the built command').toBe(true);
      expect(client.getProtocolEra()).toBe(era);
      const result = await client.callTool({ name: 'list_agents', arguments: {} });
      expect((result.structuredContent as { total: number }).total).toBe(apiAgents.length);
    });
  });

  it('the SDK transport adds only its default variables to the explicit environment', () => {
    // StdioClientTransport merges getDefaultEnvironment() under the given env, so a child
    // started by a client always also sees these. The server must not depend on them.
    const inherited = ['HOME', 'LOGNAME', 'PATH', 'SHELL', 'TERM', 'USER'];
    expect(Object.keys(getDefaultEnvironment()).filter((k) => !inherited.includes(k))).toEqual([]);
  });

  it('ignores a decoy .env, package.json and node_modules in its working directory', async () => {
    const real = await agentsFake();
    const decoy = await agentsFake();
    const cwd = tempDir();
    writeFileSync(join(cwd, '.env'), `DEVDIGEST_API_URL=${decoy.url}\n`);
    writeFileSync(join(cwd, 'package.json'), '{"type":"commonjs","main":"poison.js"}');
    for (const pkg of ['zod', '@modelcontextprotocol/server']) {
      const dir = join(cwd, 'node_modules', pkg);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'package.json'), '{"name":"poison","main":"index.js"}');
      writeFileSync(join(dir, 'index.js'), "process.stdout.write('POISON\\n');");
    }
    const server = startNode({ DEVDIGEST_API_URL: real.url }, { cwd });
    await converse(server, real);
    server.expectCleanStdout();
    expect(server.stdout).not.toContain('POISON');
    expect(server.stderr).toBe('');
    expect(decoy.requests).toEqual([]);
  });

  it('starts with the API down, answers list_agents with the unavailable text and keeps stdout clean', async () => {
    const dead = await agentsFake();
    const url = dead.url;
    await dead.close();
    const server = startNode({ DEVDIGEST_API_URL: url });
    await server.initialize();
    expect((await server.request('tools/list')).result.tools).toHaveLength(5);
    const res = await server.callTool('list_agents');
    expect(res.result.isError).toBe(true);
    expect(text(res)).toContain('./scripts/dev.sh');
    server.expectCleanStdout();
  });

  describe('shutdown', () => {
    it('exits 0 on EOF before initialize', async () => {
      const api = await agentsFake();
      const server = startNode({ DEVDIGEST_API_URL: api.url });
      server.child.stdin.end();
      expect(await server.waitForExit()).toMatchObject({ code: 0 });
    });

    it('exits 0 on EOF after initialize', async () => {
      const api = await agentsFake();
      const server = startNode({ DEVDIGEST_API_URL: api.url });
      await server.initialize();
      server.child.stdin.end();
      expect(await server.waitForExit()).toMatchObject({ code: 0 });
    });

    it('exits 0 on EOF with a call in flight and drops the API request', async () => {
      let closed = false;
      const api = await fake(['GET /agents', { handler: (_req, res) => void res.on('close', () => (closed = !res.writableFinished)) }]);
      const server = startNode({ DEVDIGEST_API_URL: api.url });
      await server.initialize();
      server.send({ jsonrpc: '2.0', id: 99, method: 'tools/call', params: { name: 'list_agents', arguments: {} } });
      expect(await server.until(() => api.requests.length === 1)).toBe(true);
      server.child.stdin.end();
      expect(await server.waitForExit()).toMatchObject({ code: 0 });
      expect(await server.until(() => closed, 2000), 'the API-side request was not closed').toBe(true);
    });

    it('stops on SIGTERM within 2 s', async () => {
      const api = await agentsFake();
      const server = startNode({ DEVDIGEST_API_URL: api.url });
      await server.initialize();
      server.child.kill('SIGTERM');
      expect(await server.waitForExit(), 'process still running after SIGTERM').toBeDefined();
    });
  });

  describe('bad DEVDIGEST_API_URL', () => {
    it.each([
      'https://127.0.0.1:3001',
      'http://evil.example:3001',
      'http://user:CANARY-secret@127.0.0.1:3001',
      'https://user:CANARY-secret@evil.example',
    ])('%s fails with exit 1 and one clean stderr line', async (url) => {
      const server = startNode({ DEVDIGEST_API_URL: url });
      expect(await server.waitForExit(3000), 'process did not exit').toMatchObject({ code: 1 });
      expect(server.stdout).toBe('');
      const lines = server.stderr.trimEnd().split('\n');
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('DEVDIGEST_API_URL');
      expect(server.stderr).not.toContain('CANARY');
      expect(server.stderr).not.toMatch(/\n\s+at |Error:/);
    });
  });

  it('survives garbage on stdin and keeps stdout clean', async () => {
    const api = await agentsFake();
    const server = startNode({ DEVDIGEST_API_URL: api.url });
    server.send('this is not json');
    await server.initialize();
    expect((await server.request('tools/list')).result.tools).toHaveLength(5);
    server.expectCleanStdout();
  });

  it('answers an API 500 with the database steps, logs its status once and keeps API error text out of stderr', async () => {
    const api = await fake(['GET /agents', { status: 500, json: { error: { code: 'x', message: 'CANARY-api-message' } } }]);
    const server = startNode({ DEVDIGEST_API_URL: api.url });
    await server.initialize();
    const res = await server.callTool('list_agents');
    expect(res.result.isError).toBe(true);
    expect(text(res)).not.toContain('CANARY');
    expect(text(res)).toContain('pnpm db:migrate');
    expect(await server.until(() => server.stderr.endsWith('\n'))).toBe(true);
    expect(server.stderr.trimEnd().split('\n')).toEqual([expect.stringMatching(/\b500\b/)]);
    expect(server.stderr).not.toContain('CANARY');
    expect(server.stderr).not.toMatch(/\n\s+at /);
    server.expectCleanStdout();
  });
});

describe('the command as installed', () => {
  it('has a shebang, the executable bit and a bin entry that points at dist/index.js', () => {
    expect(existsSync(DIST_ENTRY), 'dist/index.js is missing: run npm run build').toBe(true);
    expect(readFileSync(DIST_ENTRY, 'utf8').split('\n')[0]).toBe('#!/usr/bin/env node');
    expect(statSync(DIST_ENTRY).mode & 0o111).not.toBe(0);
    const pkg = JSON.parse(readFileSync(join(PKG_DIR, 'package.json'), 'utf8')) as { bin: Record<string, string> };
    expect(pkg.bin['devdigest-mcp']).toBe('dist/index.js');
  });

  const byName = (env: Record<string, string>, bin: string, cwd = tempDir()) =>
    new RawServer('devdigest-mcp', [], { cwd, env: { PATH: `${bin}:${dirname(process.execPath)}`, ...env } });

  it('runs by name through a symlink on PATH from a foreign directory', async () => {
    const api = await agentsFake();
    const bin = tempDir('bin');
    symlinkSync(DIST_ENTRY, join(bin, 'devdigest-mcp'));
    const server = byName({ DEVDIGEST_API_URL: api.url }, bin);
    await converse(server, api);
    server.expectCleanStdout();
    expect(server.stderr).toBe('');
  });

  it('runs through a symlink to a symlink in a path with spaces', async () => {
    const api = await agentsFake();
    const bin = tempDir('bin dir/with spaces');
    symlinkSync(DIST_ENTRY, join(bin, 'inner link'));
    symlinkSync(join(bin, 'inner link'), join(bin, 'devdigest-mcp'));
    const server = byName({ DEVDIGEST_API_URL: api.url }, bin);
    await converse(server, api);
    server.expectCleanStdout();
  });

  it('needs nothing from the rest of the repository', async () => {
    const api = await agentsFake();
    const root = tempDir('lone checkout/mcp');
    cpSync(join(PKG_DIR, 'dist'), join(root, 'dist'), { recursive: true });
    copyFileSync(join(PKG_DIR, 'package.json'), join(root, 'package.json'));
    symlinkSync(join(PKG_DIR, 'node_modules'), join(root, 'node_modules'));
    chmodSync(join(root, 'dist', 'index.js'), 0o755);
    const server = startNode({ DEVDIGEST_API_URL: api.url }, { entry: join(root, 'dist', 'index.js') });
    await converse(server, api);
    server.expectCleanStdout();
  });
});
