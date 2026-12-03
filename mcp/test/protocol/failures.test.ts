import { format } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { FailureKind } from '../../src/application/failures.js';
import { createServerFactory } from '../../src/composition.js';
import { FakeApi, type Scripted } from '../fake-api.js';
import { expectTextFor, FAILURE_ROWS, type FailureRow } from '../support/failure-texts.js';
import { call, closeSessions, connect, ERAS, singleText } from '../support/protocol.js';

const CANARY = 'CANARY-api-error-body';

let fake: FakeApi;
let log: MockInstance<typeof console.error>;
beforeEach(async () => {
  fake = await new FakeApi().start();
  log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await closeSessions();
  await fake.close();
});

const envelope = (code: string) => ({
  error: { code, message: `${CANARY} relation "agents" does not exist`, stack: `${CANARY} at db.ts:1` },
});

interface Scenario {
  readonly name: string;
  readonly scripted: Scripted;
  readonly kind: FailureKind;
  /** Replaces the representative row when the details differ. */
  readonly row?: FailureRow;
  /** Status the stderr line must name. Absent for failures without an HTTP error status. */
  readonly status?: number;
}

const retryAfter = (seconds: number): FailureRow => ({
  contains: [new RegExp(`\\b${seconds}\\b`), 'did not start a run'],
});

const SCENARIOS: Scenario[] = [
  { name: '500', scripted: { status: 500, json: envelope('internal_error') }, kind: 'server_error', status: 500 },
  { name: '403', scripted: { status: 403, json: envelope('forbidden') }, kind: 'forbidden_host', status: 403 },
  { name: '404', scripted: { status: 404, json: envelope('not_found') }, kind: 'incompatible', status: 404 },
  {
    name: '429 with Retry-After',
    scripted: { status: 429, headers: { 'retry-after': '17' }, json: envelope('internal_error') },
    kind: 'rate_limited',
    row: retryAfter(17),
    status: 429,
  },
  {
    name: '429 without Retry-After',
    scripted: { status: 429, json: envelope('internal_error') },
    kind: 'rate_limited',
    row: retryAfter(60),
    status: 429,
  },
  {
    name: 'a socket destroyed before any response',
    scripted: { handler: (req) => void req.socket.destroy() },
    kind: 'no_response',
  },
  {
    name: 'a socket destroyed mid-response',
    scripted: {
      handler: (_req, res) => {
        res.writeHead(200, { 'content-type': 'application/json', 'content-length': '5000' });
        res.write(`[{"id":"${CANARY}`);
        setTimeout(() => res.destroy(), 10);
      },
    },
    kind: 'no_response',
  },
];

const logged = () => log.mock.calls.map((args) => format(...args));

describe.each(ERAS)('API failures reach the client, %s era', (era) => {
  async function listAgents(url = fake.url) {
    const result = await call(await connect(era, createServerFactory({ apiUrl: url })), 'list_agents');
    expect(result.isError).toBe(true);
    expect(result).not.toHaveProperty('structuredContent');
    expect(JSON.stringify(result)).not.toContain(CANARY);
    expect(logged().join('\n')).not.toContain(CANARY);
    return singleText(result);
  }

  it.each(SCENARIOS)('$name is answered with the $kind text', async ({ scripted, kind, row, status }) => {
    fake.on('GET /agents', scripted);
    expectTextFor(await listAgents(), kind, row ?? FAILURE_ROWS[kind]);
    if (status !== undefined) {
      expect(logged()).toHaveLength(1);
      expect(logged()[0]).toMatch(new RegExp(`\\b${status}\\b`));
    }
  });

  it('another 4xx is answered with the internal text and logged by status and by name', async () => {
    fake.on('GET /agents', { status: 400, json: envelope('validation_error') });
    expectTextFor(await listAgents(), 'internal');
    expect(logged()).toHaveLength(2);
    expect(logged()[0]).toMatch(/\b400\b/);
    expect(logged()[1]).toBe('devdigest-mcp: internal error (Failure)');
  });

  it('a refused connection is answered with the unavailable text', async () => {
    const dead = await new FakeApi().start();
    const url = dead.url;
    await dead.close();
    expectTextFor(await listAgents(url), 'unavailable');
  });
});
