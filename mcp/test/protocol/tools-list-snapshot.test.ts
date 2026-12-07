/**
 * The final snapshot of the whole `tools/list` answer and of `instructions`, as
 * the server puts them on the wire: the composed server in both protocol eras,
 * and the built command over stdio. Criteria C1 and C26, plan section 4.
 *
 * Every expected value is written out here on purpose, and none comes from
 * `src/`. A change of this file is a change of what each client's model reads.
 * Sources of the values:
 * - texts and annotations: plan section 4, except the description of
 *   `run_agent_on_pr`, which is the user's wording (mcp/INSIGHTS.md, 2026-12-03);
 * - tool order and flat inputs: C1;
 * - `maxLength` of `repo`: plan section 4. The same limit on `agent` and
 *   `run_id`, the bounds of `pr`, `$schema` and the fields of the 2026-07-28
 *   answer are not in the plan and pin what SDK 2.4.0 sends today.
 */
import { Client, InMemoryTransport, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { afterEach, describe, expect, it } from 'vitest';
import { createServerFactory } from '../../src/composition.js';
import { FakeApi } from '../fake-api.js';
import { ERAS, type Era } from '../support/protocol.js';
import { countSentences } from '../support/sentences.js';
import { cleanupAll, startNode } from '../support/stdio.js';

const INSTRUCTIONS =
  "Use DevDigest to review a GitHub pull request with the user's configured reviewer agents, read findings of a finished review, or get a repository's accepted coding conventions. Flow: list_agents → run_agent_on_pr → get_findings; after a timeout call get_findings before running again, because each run costs money.";

const DRAFT = 'https://json-schema.org/draft/2020-12/schema';
/** A string of at most 200 characters. The format is checked by the handler, not here. */
const TEXT = { type: 'string', maxLength: 200 };
/** A positive safe integer. */
const PR = { type: 'integer', exclusiveMinimum: 0, maximum: 9007199254740991 };

const READ_ONLY_LOCAL = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

const TOOLS = [
  {
    name: 'list_agents',
    description: 'List reviewer agents configured in DevDigest. Call first to get the `agent` id for run_agent_on_pr.',
    // No input: the SDK sends an empty object schema, without `$schema` or `required`.
    inputSchema: { type: 'object', properties: {} },
    annotations: READ_ONLY_LOCAL,
  },
  {
    name: 'run_agent_on_pr',
    description:
      'Review a GitHub pull request with one agent and wait for findings. Each run costs money, so call only with an agent the user named or confirmed; otherwise ask first. After a timeout, call get_findings first.',
    inputSchema: {
      type: 'object',
      $schema: DRAFT,
      properties: { repo: TEXT, pr: PR, agent: TEXT },
      required: ['repo', 'pr', 'agent'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  {
    name: 'get_findings',
    description:
      'Get the saved verdict and findings with reasons and fixes. Call after run_agent_on_pr, or to read an earlier review without paying.',
    inputSchema: {
      type: 'object',
      $schema: DRAFT,
      properties: { repo: TEXT, pr: PR, agent: TEXT, run_id: TEXT },
      required: ['repo', 'pr'],
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'get_conventions',
    description: "Get a repository's coding conventions accepted in DevDigest. Call before writing or reviewing its code.",
    inputSchema: { type: 'object', $schema: DRAFT, properties: { repo: TEXT }, required: ['repo'] },
    annotations: READ_ONLY_LOCAL,
  },
  {
    name: 'get_blast_radius',
    description: 'Get what a pull request can break: direct callers of its changed symbols, with the endpoints and crons they reach. Call before reviewing or changing its code.',
    inputSchema: { type: 'object', $schema: DRAFT, properties: { repo: TEXT, pr: PR }, required: ['repo', 'pr'] },
    annotations: READ_ONLY_LOCAL,
  },
];

/** The whole `tools/list` result of each era. No `nextCursor`: one page holds every tool. */
const LIST_RESULT: Record<Era, object> = {
  legacy: { tools: TOOLS },
  modern: {
    tools: TOOLS,
    resultType: 'complete',
    ttlMs: 0,
    cacheScope: 'private',
    _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'devdigest-mcp', version: '0.1.0' } },
  },
};

type Json = Record<string, any>;

const fakes: FakeApi[] = [];
const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close().catch(() => undefined);
  cleanupAll();
  await Promise.all(fakes.splice(0).map((f) => f.close()));
});

async function fakeApi(): Promise<FakeApi> {
  const fake = await new FakeApi().start();
  fakes.push(fake);
  return fake;
}

const asSent = (message: unknown): Json => JSON.parse(JSON.stringify(message)) as Json;

/** The messages of a response body, which is either one JSON value or an event stream. */
function messagesOf(body: string, contentType: string): Json[] {
  if (!contentType.includes('text/event-stream')) return [JSON.parse(body) as Json];
  return body
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => JSON.parse(line.slice('data:'.length)) as Json);
}

/**
 * Connects an SDK client to the composed server and records what the server
 * sends, before the client parses it: a parser could add or drop fields.
 */
async function recordedSession(era: Era, apiUrl: string): Promise<{ client: Client; sent: Json[] }> {
  const factory = createServerFactory({ apiUrl });
  const sent: Json[] = [];
  const client = new Client(
    { name: 'snapshot-test', version: '0.0.0' },
    era === 'modern' ? { versionNegotiation: { mode: { pin: '2026-07-28' } } } : {},
  );
  closers.push(() => client.close());
  if (era === 'legacy') {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const send = serverSide.send.bind(serverSide);
    serverSide.send = (message, options) => {
      sent.push(asSent(message));
      return send(message, options);
    };
    const server = factory();
    closers.push(() => server.close());
    await server.connect(serverSide);
    await client.connect(clientSide);
  } else {
    const handler = createMcpHandler(() => factory());
    closers.push(() => handler.close());
    const transport = new StreamableHTTPClientTransport(new URL('http://test.local/mcp'), {
      fetch: async (url, init) => {
        const response = await handler.fetch(new Request(url, init));
        const type = response.headers.get('content-type') ?? '';
        sent.push(...messagesOf(await response.clone().text(), type));
        return response;
      },
    });
    await client.connect(transport);
  }
  return { client, sent };
}

/** The one result that has `key`, so that a missing or repeated answer fails. */
function onlyResultWith(sent: Json[], key: string): Json {
  const results = sent.map((message) => message.result as Json | undefined).filter((result) => result && key in result);
  expect(results, `results with ${key}`).toHaveLength(1);
  return results[0]!;
}

/** C1 and C26 as limits on what was received, so that they hold even if the snapshot above is edited. */
function expectWithinLimits(instructions: string, tools: Json[]): void {
  expect(instructions.length).toBeLessThanOrEqual(512);
  expect(countSentences(instructions)).toBeLessThanOrEqual(2);
  for (const tool of tools) {
    expect(countSentences(tool.description as string), tool.name as string).toBeLessThanOrEqual(3);
    expect(tool, tool.name as string).not.toHaveProperty('outputSchema');
    for (const [input, schema] of Object.entries(tool.inputSchema.properties as Record<string, Json>)) {
      expect(['string', 'integer'], `${tool.name}.${input}`).toContain(schema.type);
    }
  }
}

const requestLines = (fake: FakeApi): string[] => fake.requests.map((r) => `${r.method} ${r.path}`);

describe.each(ERAS)('the composed server on the wire, %s protocol', (era) => {
  it('answers tools/list and instructions exactly, with no API request', async () => {
    const fake = await fakeApi();
    const { client, sent } = await recordedSession(era, fake.url);
    await client.listTools();

    const { instructions } = onlyResultWith(sent, 'instructions');
    const list = onlyResultWith(sent, 'tools');
    expect(instructions).toBe(INSTRUCTIONS);
    expect(list).toStrictEqual(LIST_RESULT[era]);
    expectWithinLimits(instructions as string, list.tools as Json[]);
    expect(requestLines(fake)).toEqual([]);

    // The control: this server does reach the fake, so the empty list above means something.
    await client.callTool({ name: 'list_agents', arguments: {} });
    expect(requestLines(fake)).toEqual(['GET /agents']);
  });
});

describe('the built command on the wire, over stdio', () => {
  it('answers tools/list and instructions exactly, with no API request', async () => {
    const fake = await fakeApi();
    const server = startNode({ DEVDIGEST_API_URL: fake.url });

    const { instructions } = (await server.initialize()).result as Json;
    const list = (await server.request('tools/list')).result as Json;
    expect(instructions).toBe(INSTRUCTIONS);
    expect(list).toStrictEqual(LIST_RESULT.legacy);
    expectWithinLimits(instructions as string, list.tools as Json[]);
    expect(requestLines(fake)).toEqual([]);

    await server.callTool('list_agents');
    expect(requestLines(fake)).toEqual(['GET /agents']);
    server.expectCleanStdout();
  });
});
