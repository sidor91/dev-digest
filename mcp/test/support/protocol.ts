import { Client, InMemoryTransport, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createMcpHandler, type McpServer } from '@modelcontextprotocol/server';
import { expect } from 'vitest';

/** The two protocol eras the server must work in. */
export type Era = 'legacy' | 'modern';
export const ERAS: readonly Era[] = ['legacy', 'modern'];

export interface Session {
  readonly client: Client;
  readonly era: Era;
  close(): Promise<void>;
}

/**
 * Connects a real SDK client to the server factory. `legacy` is an in-memory
 * linked pair with the default client. `modern` serves the factory through
 * `createMcpHandler` and pins the client to the 2026-07-28 revision, so a
 * silent fallback to the legacy era fails connect instead of hiding.
 */
export async function connect(era: Era, factory: () => McpServer): Promise<Session> {
  const session = await open(era, factory);
  opened.push(session);
  return session;
}

const opened: Session[] = [];
/** Closes every session opened through `connect`. Call it from `afterEach`. */
export async function closeSessions(): Promise<void> {
  await Promise.all(opened.splice(0).map((s) => s.close().catch(() => undefined)));
}

async function open(era: Era, factory: () => McpServer): Promise<Session> {
  const client = new Client(
    { name: 'protocol-test', version: '0.0.0' },
    era === 'modern' ? { versionNegotiation: { mode: { pin: '2026-07-28' } } } : {},
  );
  if (era === 'legacy') {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const server = factory();
    await server.connect(serverSide);
    await client.connect(clientSide);
    return { client, era, close: async () => void (await client.close(), await server.close()) };
  }
  const handler = createMcpHandler(() => factory());
  const transport = new StreamableHTTPClientTransport(new URL('http://test.local/mcp'), {
    fetch: (url, init) => handler.fetch(new Request(url, init)),
  });
  await client.connect(transport);
  return { client, era, close: async () => void (await client.close(), await handler.close()) };
}

type Outcome<T> = { ok: true; value: T } | { ok: false; error: unknown };
const capture = <T>(p: Promise<T>): Promise<Outcome<T>> =>
  p.then((value) => ({ ok: true as const, value }), (error: unknown) => ({ ok: false as const, error }));

export type ToolInfo = Awaited<ReturnType<Client['listTools']>>['tools'][number];
export type ToolResult = Awaited<ReturnType<Client['callTool']>>;

/** The named tool, or an assertion failure. Never throws a transport error. */
export async function getTool(session: Session, name: string): Promise<ToolInfo> {
  const out = await capture(session.client.listTools());
  expect(out.ok, `tools/list rejected: ${String((out as { error?: unknown }).error)}`).toBe(true);
  const tools = (out as { value: { tools: ToolInfo[] } }).value.tools;
  expect(tools.map((t) => t.name)).toContain(name);
  return tools.find((t) => t.name === name)!;
}

/** Calls the tool; a rejected call (such as an unknown tool) is an assertion failure. */
export async function call(
  session: Session,
  name: string,
  args: Record<string, unknown> = {},
  options?: { signal?: AbortSignal },
): Promise<ToolResult> {
  const out = await capture(session.client.callTool({ name, arguments: args }, options));
  expect(out.ok, `tools/call ${name} rejected: ${String((out as { error?: unknown }).error)}`).toBe(true);
  return (out as { value: ToolResult }).value;
}

/** Text of the single content block, asserting there is exactly one. */
export function singleText(result: ToolResult): string {
  const content = result.content as { type: string; text?: string }[];
  expect(content).toHaveLength(1);
  expect(content[0]!.type).toBe('text');
  return content[0]!.text ?? '';
}
