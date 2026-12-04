import { existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeApi } from '../fake-api.js';
import { apiAgents } from '../fixtures/agents.js';
import * as f from '../fixtures/reads.js';
import { AGENT_ID } from '../support/operations.js';
import { cleanupAll, PKG_DIR, RawServer, startNode, tempDir } from '../support/stdio.js';

/**
 * A proxy from the environment must not see the requests to the loopback API.
 * Node 22.14 ignores these variables, so there these tests pass whatever the adapter does.
 * They are meaningful on Node 22.21+ and 24. To run the built command on such a Node:
 *   DEVDIGEST_MCP_TEST_NODE=/path/to/node npm test
 */
const NODE = process.env.DEVDIGEST_MCP_TEST_NODE?.trim() || process.execPath;

interface Proxy {
  readonly url: string;
  /** Requests in absolute-URL form and CONNECT tunnels, as `METHOD target`. */
  readonly seen: string[];
  /** Counts every TCP connection, including one that sends no valid request. */
  readonly connections: () => number;
}

const servers: Server[] = [];
const fakes: FakeApi[] = [];
afterEach(async () => {
  cleanupAll();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
  await Promise.all(fakes.splice(0).map((fake) => fake.close()));
});

/** Records everything and forwards nothing. */
async function recordingProxy(): Promise<Proxy> {
  const seen: string[] = [];
  let connections = 0;
  const server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    res.writeHead(502).end();
  });
  server.on('connect', (req, socket) => {
    seen.push(`CONNECT ${req.url}`);
    socket.on('error', () => undefined);
    socket.end('HTTP/1.1 502 Bad Gateway\r\ncontent-length: 0\r\n\r\n');
  });
  server.on('connection', () => (connections += 1));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, connections: () => connections };
}

async function fakeApi(route: string, json: unknown): Promise<FakeApi> {
  const fake = await new FakeApi().on(route, { json }).start();
  fakes.push(fake);
  return fake;
}

/** The whole environment of the child. There is no NO_PROXY. */
const proxyEnv = (api: FakeApi, proxy: Proxy): Record<string, string> => ({
  DEVDIGEST_API_URL: api.url,
  NODE_USE_ENV_PROXY: '1',
  HTTP_PROXY: proxy.url,
  http_proxy: proxy.url,
});

const requested = (api: FakeApi) => api.requests.map((r) => `${r.method} ${r.path}`);

describe('with a proxy configured in the environment', () => {
  it('the Node under test exists', () => {
    expect(existsSync(NODE), `DEVDIGEST_MCP_TEST_NODE does not exist: ${NODE}`).toBe(true);
  });

  it('list_agents of the built command reaches the API and the proxy gets nothing', async () => {
    const api = await fakeApi('GET /agents', apiAgents);
    const proxy = await recordingProxy();
    const server = startNode(proxyEnv(api, proxy), { node: NODE });
    await server.initialize();
    const res = await server.callTool('list_agents');
    expect(proxy.seen).toEqual([]);
    expect(proxy.connections()).toBe(0);
    expect(requested(api)).toEqual(['GET /agents']);
    expect(res.result.isError ?? false).toBe(false);
    expect(res.result.structuredContent.agents).toHaveLength(apiAgents.length);
    server.expectCleanStdout();
  });

  // The built adapter is called directly, so that only the one write is sent through the proxy settings.
  it('startReview of the built adapter reaches the API and the proxy gets nothing', async () => {
    const api = await fakeApi('POST /pulls/:id/review', {
      pr_id: f.PULL_ID,
      runs: [{ run_id: f.RUN_ID, agent_id: AGENT_ID, agent_name: 'A' }],
      reviews: [],
    });
    const proxy = await recordingProxy();
    const adapter = pathToFileURL(join(PKG_DIR, 'dist', 'api', 'client.js')).href;
    const script = `
      const { DevDigestApi } = await import(process.argv[1]);
      const api = new DevDigestApi(process.env.DEVDIGEST_API_URL);
      const outcome = await api.startReview('${f.PULL_ID}', '${AGENT_ID}')
        .then((started) => started.runId, (error) => 'failed: ' + error.kind);
      process.stdout.write(outcome);
    `;
    const child = new RawServer(NODE, ['--input-type=module', '-e', script, adapter], {
      cwd: tempDir(),
      env: proxyEnv(api, proxy),
    });
    expect(await child.waitForExit(5000), `no exit; stderr=${child.stderr}`).toBeDefined();
    expect(proxy.seen).toEqual([]);
    expect(proxy.connections()).toBe(0);
    expect(requested(api)).toEqual([`POST /pulls/${f.PULL_ID}/review`]);
    expect(child.stdout).toBe(f.RUN_ID);
  });
});
