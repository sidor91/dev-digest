import type { ServerResponse } from 'node:http';
import { format } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { DevDigestApi } from '../../src/api/client.js';
import { Failure, type FailureKind } from '../../src/application/failures.js';
import { FakeApi, type Scripted } from '../fake-api.js';
import { apiAgents } from '../fixtures/agents.js';
import * as f from '../fixtures/reads.js';
import { ADAPTER_READS, normalize } from '../support/allowlist.js';
import { badIds, GOOD_IDS } from '../support/ids.js';

interface Operation {
  readonly name: string;
  /** Route for a given path id. */
  readonly route: (id: string) => string;
  /** A valid path id, for the operations that take one. */
  readonly id?: string;
  readonly call: (api: DevDigestApi, signal: AbortSignal, id: string) => Promise<unknown>;
  readonly budgetMs: number;
  readonly notFound: FailureKind;
  readonly body: unknown;
  readonly expected: unknown;
}

const OPERATIONS: Operation[] = [
  {
    name: 'listRepos',
    route: () => '/repos',
    call: (api, signal) => api.listRepos(signal),
    budgetMs: 10_000,
    notFound: 'incompatible',
    body: f.apiRepos,
    expected: f.repoRecords,
  },
  {
    name: 'listPulls',
    route: (id) => `/repos/${id}/pulls`,
    id: f.REPO_ID,
    call: (api, signal, id) => api.listPulls(id, signal),
    budgetMs: 60_000,
    notFound: 'repo_not_found',
    body: f.apiPulls,
    expected: f.pullRecords,
  },
  {
    name: 'getPull',
    route: (id) => `/pulls/${id}`,
    id: f.PULL_ID,
    call: (api, signal, id) => api.getPull(id, signal),
    budgetMs: 30_000,
    notFound: 'pull_not_found',
    body: f.apiPullDetail,
    expected: f.pullSnapshot,
  },
  {
    name: 'listRuns',
    route: (id) => `/pulls/${id}/runs`,
    id: f.PULL_ID,
    call: (api, signal, id) => api.listRuns(id, signal),
    budgetMs: 10_000,
    notFound: 'pull_not_found',
    body: f.apiRuns,
    expected: f.runRecords,
  },
  {
    name: 'listReviews',
    route: (id) => `/pulls/${id}/reviews`,
    id: f.PULL_ID,
    call: (api, signal, id) => api.listReviews(id, signal),
    budgetMs: 10_000,
    notFound: 'pull_not_found',
    body: [f.apiReview, f.apiSeedReview],
    expected: [f.reviewRecord, f.seedReviewRecord],
  },
  {
    name: 'listConventions',
    route: (id) => `/repos/${id}/conventions`,
    id: f.REPO_ID,
    call: (api, signal, id) => api.listConventions(id, signal),
    budgetMs: 10_000,
    notFound: 'repo_not_found',
    body: f.apiConventions,
    expected: f.conventionRecords,
  },
  {
    name: 'getBlastRadius',
    route: (id) => `/pulls/${id}/blast`,
    id: f.PULL_ID,
    call: (api, signal, id) => api.getBlastRadius(id, signal),
    budgetMs: 10_000,
    notFound: 'pull_not_found',
    body: f.apiBlastRadius,
    expected: f.blastRadiusRecord,
  },
];
const op = (name: string): Operation => OPERATIONS.find((o) => o.name === name)!;

let fake: FakeApi;
let log: MockInstance<typeof console.error>;
const realTimeout = AbortSignal.timeout.bind(AbortSignal);

beforeEach(async () => {
  fake = await new FakeApi().start();
  log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fake.close();
});

const script = (operation: Operation, scripted: Scripted) => fake.on(`GET ${operation.route(':id')}`, scripted);

interface Outcome {
  /** `resolved`, `Failure:<kind>` or the error name. Short, so a failed assertion stays readable. */
  readonly is: string;
  readonly value?: unknown;
  readonly error?: unknown;
}

function run(operation: Operation, id = operation.id ?? '', signal = new AbortController().signal, url = fake.url): Promise<Outcome> {
  return operation.call(new DevDigestApi(url), signal, id).then(
    (value): Outcome => ({ is: 'resolved', value }),
    (error: unknown): Outcome => ({
      is: error instanceof Failure ? `Failure:${error.kind}` : (error as Error).name,
      error,
    }),
  );
}

/** Answers with `body` and returns what the operation made of it. */
function answered(operation: Operation, body: unknown): Promise<Outcome> {
  script(operation, { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
  return run(operation);
}

async function expectRecords(operation: Operation, body: unknown, expected: unknown): Promise<void> {
  const outcome = await answered(operation, body);
  expect(outcome.is).toBe('resolved');
  expect(outcome.value).toStrictEqual(expected);
}

/** Nothing of a response may travel with a failure. */
function expectNoLeak(error: unknown): void {
  const { message, stack, cause, details } = error as Failure;
  expect(cause).toBeUndefined();
  expect(JSON.stringify([message, stack, details])).not.toContain('CANARY');
}

async function expectIncompatible(operation: Operation, body: unknown): Promise<void> {
  const outcome = await answered(operation, body);
  expect(outcome.is).toBe('Failure:incompatible');
  expectNoLeak(outcome.error);
}

/** A copy of `body` with the value at a dotted path replaced, or removed when `value` is omitted. */
function edit(body: unknown, path: string, ...value: [unknown?]): unknown {
  const copy = structuredClone(body) as Record<string, any>;
  const keys = path.split('.');
  let node = copy;
  for (const key of keys.slice(0, -1)) node = node[key];
  const last = keys.at(-1)!;
  expect(Object.keys(node), `the fixture has no ${path}`).toContain(last);
  if (value.length === 0) delete node[last];
  else node[last] = value[0];
  return copy;
}

/** Every object gets one more field. */
function withExtras(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withExtras);
  if (value === null || typeof value !== 'object') return value;
  return {
    ...Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withExtras(v)])),
    surprise: `${f.READ_CANARY}-surprise`,
  };
}

describe.each(OPERATIONS)('$name', (operation) => {
  it('sends exactly one bare GET', async () => {
    expect((await answered(operation, operation.body)).is).toBe('resolved');
    expect(fake.requests).toHaveLength(1);
    const request = fake.requests[0]!;
    expect([request.method, request.path, request.body]).toEqual(['GET', operation.route(operation.id ?? ''), '']);
    for (const header of ['origin', 'authorization', 'cookie', 'content-type']) {
      expect(request.headers).not.toHaveProperty(header);
    }
  });

  it('maps the full server response to its records and drops everything else', async () => {
    await expectRecords(operation, operation.body, operation.expected);
    expect(log).not.toHaveBeenCalled();
  });

  it('ignores fields it does not know, at every level', async () => {
    await expectRecords(operation, withExtras(operation.body), operation.expected);
  });

  it(`has a budget of ${operation.budgetMs} ms and is no_response when it is spent`, async () => {
    const requested: number[] = [];
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      requested.push(ms);
      return realTimeout(200);
    });
    script(operation, { handler: () => {} });
    const outcome = await run(operation);
    expect(outcome.is).toBe('Failure:no_response');
    expect(requested).toEqual([operation.budgetMs]);
    expect(fake.requests).toHaveLength(1);
  });

  it.each<[number, FailureKind]>([
    [404, operation.notFound],
    [400, 'internal'],
    [403, 'forbidden_host'],
    [429, 'rate_limited'],
    [500, 'server_error'],
    [503, 'server_error'],
  ])('answers HTTP %i with %s, once, without the response', async (status, kind) => {
    script(operation, {
      status,
      headers: { 'retry-after': '7' },
      json: { error: { code: 'not_found', message: `${f.READ_CANARY} Pull request not found`, details: f.READ_CANARY } },
    });
    const outcome = await run(operation);
    expect(outcome.is).toBe(`Failure:${kind}`);
    expect(fake.requests).toHaveLength(1);
    expectNoLeak(outcome.error);
    if (kind === 'rate_limited') expect((outcome.error as Failure).details?.retryAfterSeconds).toBe(7);
    const lines = log.mock.calls.map((args) => format(...args));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(new RegExp(`\\b${status}\\b`));
    expect(lines[0]).not.toContain('CANARY');
  });

  it.each([301, 302, 307, 308])('does not follow a %i redirect', async (status) => {
    script(operation, { status, headers: { location: '/elsewhere' } });
    fake.on('GET /elsewhere', { json: operation.body });
    expect((await run(operation)).is).toBe('Failure:incompatible');
    expect(fake.requests).toHaveLength(1);
  });

  it('is unavailable when the connection is refused', async () => {
    const dead = await new FakeApi().start();
    const url = dead.url;
    await dead.close();
    expect((await run(operation, operation.id, undefined, url)).is).toBe('Failure:unavailable');
  });

  it('is no_response, without a retry, when the connection is lost', async () => {
    script(operation, { handler: (req) => void req.socket.destroy() });
    expect((await run(operation)).is).toBe('Failure:no_response');
    expect(fake.requests).toHaveLength(1);
  });

  it.each([
    ['HTML', `<html>${f.READ_CANARY}</html>`],
    ['broken JSON', `[{"id":"${f.READ_CANARY}`],
    ['an empty body', ''],
    ['null', 'null'],
    ['a string', `"${f.READ_CANARY}"`],
    ['an empty object', '{}'],
    ['a list of strings', `["${f.READ_CANARY}"]`],
  ])('is incompatible for %s', async (_name, body) => {
    script(operation, { body });
    const outcome = await run(operation);
    expect(outcome.is).toBe('Failure:incompatible');
    expectNoLeak(outcome.error);
  });

  it('is incompatible for a body over 16 MiB', async () => {
    const json = JSON.stringify(operation.body);
    script(operation, { body: json + ' '.repeat(16 * 1024 * 1024 + 1 - Buffer.byteLength(json)) });
    expect((await run(operation)).is).toBe('Failure:incompatible');
  });

  it('sends nothing when the caller has already aborted', async () => {
    script(operation, { json: operation.body });
    expect((await run(operation, operation.id, AbortSignal.abort())).is).toBe('AbortError');
    expect(fake.requests).toHaveLength(0);
  });

  it("rejects with AbortError and closes the connection on the caller's abort", async () => {
    let closedEarly = false;
    script(operation, { handler: (_req, res: ServerResponse) => void res.on('close', () => (closedEarly = !res.writableFinished)) });
    const controller = new AbortController();
    const pending = run(operation, operation.id, controller.signal);
    await vi.waitFor(() => expect(fake.requests).toHaveLength(1), { timeout: 1000 });
    controller.abort();
    expect((await pending).is).toBe('AbortError');
    await vi.waitFor(() => expect(closedEarly).toBe(true), { timeout: 2000 });
    expect(log).not.toHaveBeenCalled();
  });
});

const BAD_IDS = badIds(f.PULL_ID);
const BY_ID = OPERATIONS.filter((o) => o.id !== undefined);

describe.each(BY_ID)('$name path id', (operation) => {
  // The valid call afterwards shows that the id, and nothing else, stopped the first one.
  it.each(BAD_IDS)('rejects %s as internal without a request', async (_name, id) => {
    script(operation, { json: operation.body });
    const outcome = await run(operation, id);
    expect(outcome.is).toBe('Failure:internal');
    expect(fake.requests).toHaveLength(0);
    expect((await run(operation)).is).toBe('resolved');
    expect(fake.requests.map((r) => r.path)).toEqual([operation.route(operation.id!)]);
  });

  it.each(GOOD_IDS)('accepts %s', async (id) => {
    script(operation, { json: operation.body });
    expect((await run(operation, id)).is).toBe('resolved');
    expect(fake.requests.map((r) => r.path.toLowerCase())).toEqual([operation.route(id).toLowerCase()]);
  });
});

interface Field {
  readonly path: string;
  /** A value of the wrong type or outside the allowed set. */
  readonly wrong: unknown;
  /** The record that results from `null`. Absent: `null` is not allowed. */
  readonly whenNull?: (records: any) => void;
  /** May be left out altogether. */
  readonly optional?: boolean;
}

const nulled = (path: string) => (records: any) => {
  const keys = path.split('.');
  let node = records;
  for (const key of keys.slice(0, -1)) node = node[key];
  node[keys.at(-1)!] = null;
};

/** The consumed fields of each response, on one fixture item. */
const FIELDS: Record<string, Field[]> = {
  listRepos: [
    { path: '0.id', wrong: 7 },
    { path: '0.owner', wrong: 7 },
    { path: '0.name', wrong: 7 },
  ],
  listPulls: [
    { path: '0.id', wrong: 7 },
    { path: '0.number', wrong: '482' },
  ],
  getPull: [
    { path: 'id', wrong: 7 },
    { path: 'number', wrong: '482' },
    { path: 'head_sha', wrong: 7 },
    { path: 'commits', wrong: {} },
    { path: 'commits.0.sha', wrong: 7 },
    { path: 'commits.0.committed_at', wrong: 7, optional: true, whenNull: nulled('commits.0.authoredAt') },
  ],
  listRuns: [
    { path: '1.run_id', wrong: 7 },
    { path: '1.agent_id', wrong: 7, whenNull: nulled('1.agentId') },
    { path: '1.agent_name', wrong: 7, whenNull: nulled('1.agentName') },
    { path: '1.status', wrong: 7, whenNull: (r) => (r[1].status = 'unknown') },
    { path: '1.ran_at', wrong: 7, whenNull: nulled('1.startedAt') },
    { path: '1.score', wrong: '61', whenNull: nulled('1.score') },
    { path: '1.blockers', wrong: '1', whenNull: nulled('1.blockers') },
  ],
  listReviews: [
    { path: '0.run_id', wrong: 7, whenNull: nulled('0.runId') },
    { path: '0.agent_id', wrong: 7, whenNull: nulled('0.agentId') },
    { path: '0.agent_name', wrong: 7, whenNull: nulled('0.agentName') },
    { path: '0.kind', wrong: 7 },
    { path: '0.verdict', wrong: 'reject', whenNull: nulled('0.verdict') },
    { path: '0.summary', wrong: 7, whenNull: nulled('0.summary') },
    { path: '0.score', wrong: '61', whenNull: nulled('0.score') },
    { path: '0.created_at', wrong: 7 },
    { path: '0.findings', wrong: {} },
    { path: '0.findings.0.severity', wrong: 'LOW' },
    { path: '0.findings.0.category', wrong: 7 },
    { path: '0.findings.0.file', wrong: 7 },
    { path: '0.findings.0.start_line', wrong: '12' },
    { path: '0.findings.0.end_line', wrong: '14' },
    { path: '0.findings.0.title', wrong: 7 },
    { path: '0.findings.0.rationale', wrong: 7 },
    { path: '0.findings.0.suggestion', wrong: 7, whenNull: nulled('0.findings.0.suggestion') },
    { path: '0.findings.0.confidence', wrong: '0.9' },
    { path: '0.findings.0.dismissed_at', wrong: 7, whenNull: (r) => (r[0].findings[0].dismissed = false) },
  ],
  listConventions: [
    { path: '0.rule', wrong: 7 },
    { path: '0.status', wrong: 'maybe' },
    { path: '0.evidence_path', wrong: 7, whenNull: nulled('0.evidencePath') },
    { path: '0.evidence_start_line', wrong: '12', whenNull: nulled('0.evidenceStartLine') },
    { path: '0.evidence_end_line', wrong: '18', whenNull: nulled('0.evidenceEndLine') },
  ],
  getBlastRadius: [
    { path: 'changed_symbols', wrong: {} },
    { path: 'changed_symbols.0.name', wrong: 7 },
    { path: 'changed_symbols.0.file', wrong: 7 },
    { path: 'downstream', wrong: {} },
    { path: 'downstream.0.symbol', wrong: 7 },
    { path: 'downstream.0.callers', wrong: {} },
    { path: 'downstream.0.callers.0.name', wrong: 7 },
    { path: 'downstream.0.callers.0.file', wrong: 7 },
    { path: 'downstream.0.callers.0.line', wrong: '7' },
    { path: 'downstream.0.endpoints_affected', wrong: 'GET /public' },
    { path: 'downstream.0.crons_affected', wrong: 'nightly' },
    { path: 'summary', wrong: 7 },
    { path: 'degraded', wrong: 'no', optional: true },
    { path: 'link_sha', wrong: 7, optional: true },
  ],
};

describe.each(Object.entries(FIELDS))('%s response shape', (name, fields) => {
  const operation = op(name);

  it.each(fields)('$path: a value of another kind is incompatible', async ({ path, wrong }) => {
    await expectIncompatible(operation, edit(operation.body, path, wrong));
  });

  it.each(fields.filter((x) => !x.optional))('$path: leaving it out is incompatible', async ({ path }) => {
    await expectIncompatible(operation, edit(operation.body, path));
  });

  it.each(fields)('$path: null', async ({ path, whenNull }) => {
    const body = edit(operation.body, path, null);
    if (!whenNull) return expectIncompatible(operation, body);
    const expected = structuredClone(operation.expected);
    whenNull(expected);
    await expectRecords(operation, body, expected);
  });
});

/** The same responses with the consumed fields alone. */
const only = (items: object[], keys: string[]) =>
  items.map((item) => Object.fromEntries(Object.entries(item).filter(([k]) => keys.includes(k))));

const CONSUMED: [string, () => unknown][] = [
  ['listRepos', () => only(f.apiRepos, ['id', 'owner', 'name'])],
  ['listPulls', () => only(f.apiPulls, ['id', 'number'])],
  [
    'getPull',
    () => ({
      ...only([f.apiPullDetail], ['id', 'number', 'head_sha'])[0],
      commits: only(f.apiPullDetail.commits, ['sha', 'committed_at']),
    }),
  ],
  [
    'listRuns',
    () => only(f.apiRuns, ['run_id', 'agent_id', 'agent_name', 'status', 'ran_at', 'score', 'blockers']),
  ],
  [
    'listReviews',
    () =>
      only(
        [f.apiReview, f.apiSeedReview],
        ['run_id', 'agent_id', 'agent_name', 'kind', 'verdict', 'summary', 'score', 'created_at', 'findings'],
      ).map((review) => ({
        ...review,
        findings: only(review.findings as object[], [
          'severity', 'category', 'file', 'start_line', 'end_line', 'title',
          'rationale', 'suggestion', 'confidence', 'dismissed_at',
        ]),
      })),
  ],
  [
    'listConventions',
    () => only(f.apiConventions, ['rule', 'status', 'evidence_path', 'evidence_start_line', 'evidence_end_line']),
  ],
];

describe('only the consumed fields are required', () => {
  it.each(CONSUMED)('%s', async (name, body) => {
    await expectRecords(op(name), body(), op(name).expected);
  });
});

describe('empty lists', () => {
  it.each(['listRepos', 'listPulls', 'listRuns', 'listReviews', 'listConventions'])('%s accepts one', async (name) => {
    await expectRecords(op(name), [], []);
  });

  it('getPull accepts a pull request without commits', async () => {
    await expectRecords(op('getPull'), { ...f.apiPullDetail, commits: [] }, { ...f.pullSnapshot, commits: [] });
  });

  it('listReviews accepts a review without findings', async () => {
    await expectRecords(op('listReviews'), [{ ...f.apiReview, findings: [] }], [{ ...f.reviewRecord, findings: [] }]);
  });
});

describe('blast radius values', () => {
  it('keeps a degraded map with its reason', async () => {
    await expectRecords(op('getBlastRadius'), f.apiBlastRadiusDegraded, f.blastRadiusDegradedRecord);
  });

  it.each(['flag_off', 'index_failed', 'index_partial', 'repo_too_large', 'no_data'])('keeps reason %s', async (reason) => {
    await expectRecords(op('getBlastRadius'), { ...f.apiBlastRadiusDegraded, reason }, { ...f.blastRadiusDegradedRecord, reason });
  });

  it.each(['unknown', '', 'FLAG_OFF', 'constructor', null, 7])('is incompatible for reason %j', async (reason) => {
    await expectIncompatible(op('getBlastRadius'), { ...f.apiBlastRadiusDegraded, reason });
  });

  it('accepts a map without degraded, reason and link_sha', async () => {
    const { degraded: _d, link_sha: _l, ...bare } = f.apiBlastRadius;
    const { degraded: _d2, link_sha: _l2, ...expected } = f.blastRadiusRecord;
    await expectRecords(op('getBlastRadius'), bare, expected);
  });
});

describe('values', () => {
  it.each(['a1b2c3d4e5f6', '0f9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e', 'abc1234'])('getPull keeps head_sha %s', async (sha) => {
    await expectRecords(op('getPull'), { ...f.apiPullDetail, head_sha: sha }, { ...f.pullSnapshot, headSha: sha });
  });

  it.each([
    ['running', 'running'],
    ['done', 'done'],
    ['failed', 'failed'],
    ['cancelled', 'cancelled'],
    // AC-75: a run waiting for a slot is active, so it reads as running.
    ['queued', 'running'],
    ['paused', 'unknown'],
    ['DONE', 'unknown'],
    ['', 'unknown'],
    ['constructor', 'unknown'],
    [null, 'unknown'],
  ])('run status %j is %s', async (status, mapped) => {
    await expectRecords(op('listRuns'), [{ ...f.apiRun, status }], [{ ...f.runRecord, status: mapped }]);
  });

  it.each(['request_changes', 'approve', 'comment'])('review verdict %s is kept', async (verdict) => {
    await expectRecords(op('listReviews'), [{ ...f.apiReview, verdict }], [{ ...f.reviewRecord, verdict }]);
  });

  it.each(['APPROVE', '', 'constructor'])('review verdict %j is incompatible', async (verdict) => {
    await expectIncompatible(op('listReviews'), [{ ...f.apiReview, verdict }]);
  });

  it.each(['critical', '', null])('finding severity %j is incompatible', async (severity) => {
    await expectIncompatible(op('listReviews'), edit([f.apiReview], '0.findings.2.severity', severity));
  });

  it.each(['summary', 'review'])('review kind %s is kept', async (kind) => {
    await expectRecords(op('listReviews'), [{ ...f.apiReview, kind }], [{ ...f.reviewRecord, kind }]);
  });

  it('agent ids are plain strings', async () => {
    await expectRecords(op('listRuns'), [{ ...f.apiRun, agent_id: 'agent-7' }], [{ ...f.runRecord, agentId: 'agent-7' }]);
    await expectRecords(
      op('listReviews'),
      [{ ...f.apiReview, agent_id: 'agent-7' }],
      [{ ...f.reviewRecord, agentId: 'agent-7' }],
    );
  });
});

/** Ids that can later reach a path or an error text. */
const RESPONSE_IDS: [string, string, string][] = [
  ['listRepos', '1.id', '1.id'],
  ['listPulls', '0.id', '0.id'],
  ['getPull', 'id', 'id'],
  ['listRuns', '1.run_id', '1.runId'],
  ['listReviews', '0.run_id', '0.runId'],
];

const UUID = f.PULL_ID;
const BAD_RESPONSE_IDS: [string, string][] = [
  ['empty', ''],
  ['a word', 'abc'],
  ['a traversal', `../${UUID}`],
  ['a UUID with a trailing slash', `${UUID}/`],
  ['a UUID with a trailing newline', `${UUID}\n`],
  ['markup around a canary', `<${f.READ_CANARY}>`],
];

describe.each(RESPONSE_IDS)('%s response id %s', (name, path, recordPath) => {
  const operation = op(name);

  it.each(BAD_RESPONSE_IDS)('is incompatible when it is %s', async (_name, id) => {
    await expectIncompatible(operation, edit(operation.body, path, id));
  });

  // Either case, and no RFC version bits.
  it.each([GOOD_IDS[1]!, GOOD_IDS[2]!])('may be %s', async (id) => {
    const expected = structuredClone(operation.expected) as any;
    const keys = recordPath.split('.');
    let node = expected;
    for (const key of keys.slice(0, -1)) node = node[key];
    node[keys.at(-1)!] = id;
    await expectRecords(operation, edit(operation.body, path, id), expected);
  });
});

describe('the adapter over all its reads', () => {
  it('sends the eight GET routes of the plan and nothing else', async () => {
    fake.on('GET /agents', { json: apiAgents });
    for (const operation of OPERATIONS) script(operation, { json: operation.body });
    const api = new DevDigestApi(fake.url);
    const { signal } = new AbortController();
    const results = await Promise.allSettled([
      api.listAgents(signal),
      ...OPERATIONS.map((operation) => operation.call(api, signal, operation.id ?? '')),
    ]);
    expect(results.map((r) => r.status)).toEqual(Array.from({ length: 8 }, () => 'fulfilled'));
    expect(fake.requests).toHaveLength(8);
    expect(fake.requests.map(normalize).sort()).toEqual([...ADAPTER_READS].sort());
    for (const request of fake.requests) {
      expect(request.body).toBe('');
      for (const header of ['origin', 'authorization', 'cookie']) expect(request.headers).not.toHaveProperty(header);
    }
  });
});
