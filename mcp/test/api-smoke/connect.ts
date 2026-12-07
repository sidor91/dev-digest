import { existsSync } from 'node:fs';
import { Agent, createServer, request, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { buffer } from 'node:stream/consumers';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { expect } from 'vitest';
import { DIST_ENTRY, tempDir } from '../support/stdio.js';
import type { PostAnswer, Smoke } from './scenarios.js';

// The built command over stdio, with a forwarder of the suite between it and the
// API. The result of a tool call cannot show every changed answer of the API, so
// the forwarder keeps the answer of the POST for the scenario that sends it.

/**
 * Listens on loopback and sends what it gets to `apiUrl` and nowhere else: every
 * GET, and at most one POST. It records each POST that reaches it.
 */
async function startForwarder(apiUrl: string) {
  const posts: PostAnswer[] = [];
  // Its own, so that no proxy setting of the environment applies.
  const agent = new Agent();
  let posted = false;

  const forward = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = req.method!;
    if (method !== 'GET' && (method !== 'POST' || posted)) {
      if (method === 'POST') posts.push({ status: 405, body: '' });
      res.writeHead(405).end();
      return;
    }
    if (method === 'POST') posted = true;
    // Without `host`, so that the API is named as it is, not as this forwarder.
    const { host: _own, ...headers } = req.headers;
    const sent = await buffer(req);
    const answer = await new Promise<IncomingMessage>((resolve, reject) => {
      request(apiUrl, { agent, method, path: req.url, headers }, resolve).on('error', reject).end(sent);
    });
    const body = await buffer(answer);
    const status = answer.statusCode!;
    // Before the server gets the answer, so that it is there when its call returns.
    if (method === 'POST') posts.push({ status, body: body.toString('utf8') });
    res.writeHead(status, answer.headers).end(body);
  };

  // A broken exchange stays broken: no answer is made up for the server.
  const server = createServer((req, res) => void forward(req, res).catch(() => res.destroy()));
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    posts,
    close(): void {
      server.closeAllConnections();
      server.close();
      agent.destroy();
    },
  };
}

/**
 * Connects a client to the built server in front of the API at `apiUrl`. Closing
 * the client also closes the forwarder.
 */
export async function connect(apiUrl: string): Promise<{ readonly client: Client; readonly smoke: Smoke }> {
  expect(existsSync(DIST_ENTRY), `${DIST_ENTRY} is missing: run npm run build (test:api does it)`).toBe(true);
  const forwarder = await startForwarder(apiUrl);
  const client = new Client({ name: 'api-smoke', version: '0' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });
  client.onclose = () => forwarder.close();
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [DIST_ENTRY],
        cwd: tempDir(),
        env: { DEVDIGEST_API_URL: forwarder.url },
        stderr: 'inherit',
      }),
    );
  } catch (error) {
    forwarder.close();
    throw error;
  }
  return { client, smoke: { client, apiUrl, posts: forwarder.posts } };
}
