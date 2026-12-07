/**
 * The requests of follow-up, joining and timed-out calls, compared with the
 * allowlist of their tool call by call, with at most one POST per call, in both
 * protocol eras (criterion C19, plan section 3 and T12). These are the flows that
 * allowlist.test.ts, refusal-cells.test.ts, run-agent-on-pr-allowlist.test.ts and
 * run-agent-on-pr-given-up.test.ts leave out. What the calls answer is asserted
 * only as far as it shows that the flow is the one meant. The follow-ups and
 * joins run on a clock that is 20 times fast, the timeouts on the composed server.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServerFactory } from '../../src/composition.js';
import { FakeApi } from '../fake-api.js';
import { SECURITY_ID, securityReviewer } from '../fixtures/agents.js';
import { ARGS, requestsOf, runRow, runUuid } from '../fixtures/history.js';
import { apiConventions, apiRepos, PULL_ID } from '../fixtures/reads.js';
import { normalize, violations } from '../support/allowlist.js';
import { liveRuns } from '../support/live-runs.js';
import { call, closeSessions, connect, ERAS, getTool, singleText, type Era, type ToolResult } from '../support/protocol.js';
import { payloadOf } from '../support/results.js';
import { json, NEW_RUN, newReview, OLD_RUN, postsOf, runAgentServer, runFake } from '../support/run-agent.js';

const RUN = 'run_agent_on_pr';
const READ = 'get_findings';
const RUN_ARGS = { ...ARGS, agent: SECURITY_ID } as const;
const FOREIGN_RUN = runUuid(55);
const POST = 'POST /pulls/:id/review';
const BEFORE_POST = ['GET /agents', 'GET /repos', 'GET /repos/:id/pulls', 'GET /pulls/:id', 'GET /pulls/:id/runs'];

const START_UNKNOWN = /^The run may have started, but DevDigest did not confirm it\./;
const RUN_FAILED = /^The review run failed\./;
const STATUS_UNKNOWN = /^The status of the review run is unknown\./;

const fakes: FakeApi[] = [];
beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await closeSessions();
  await Promise.all(fakes.splice(0).map((f) => f.close()));
});
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function started(fake: FakeApi): Promise<FakeApi> {
  fakes.push(await fake.start());
  return fake;
}

type Factory = ReturnType<typeof createServerFactory>;

/** One process: its servers share the cache and the run ledger. */
const processFor = (fake: FakeApi, waitSeconds = 100): Factory =>
  runAgentServer(fake.url, { waitSeconds }, undefined, { findings: true });

/** One call, whose own requests must be those of its tool, with at most one POST among them. */
async function ask(era: Era, fake: FakeApi, factory: Factory, tool = RUN, args: object = RUN_ARGS) {
  const from = fake.requests.length;
  const result = await call(await connect(era, factory), tool, { ...args });
  const sent = fake.requests.slice(from);
  expect(sent.length, `${tool} sent nothing`).toBeGreaterThan(0);
  expect(violations(tool, 1, sent)).toEqual([]);
  return { result, routes: sent.map(normalize) };
}

const postCount = (routes: readonly string[]): number => routes.filter((route) => route === POST).length;

function expectFailure(result: ToolResult, text: RegExp): void {
  expect(result.isError, 'not a failure').toBe(true);
  expect(singleText(result)).toMatch(text);
}

/**
 * A fake on which the connection for every POST ends with no answer. `show` lists
 * the run that DevDigest started all the same, with the status of `state`.
 */
async function lostPostFake({ afterMs = 0 } = {}) {
  const fake = await started(runFake({ reviews: [newReview(NEW_RUN)] }));
  const state = { status: 'done' };
  let listed = false;
  fake
    .on('POST /pulls/:id/review', { handler: (req) => void setTimeout(() => req.socket.destroy(), afterMs) })
    .on(
      'GET /pulls/:id/runs',
      json(() => {
        const old = runRow({ run_id: OLD_RUN, ran_at: '2026-11-01T00:00:00.000Z' });
        const mine = runRow({
          run_id: NEW_RUN,
          agent_id: SECURITY_ID,
          agent_name: securityReviewer.name,
          status: state.status,
          ran_at: '2026-12-02T09:30:00.000Z',
          blockers: state.status === 'done' ? 2 : null,
        });
        return { body: listed ? [old, mine] : [old] };
      }),
    );
  return { fake, state, show: (): void => void (listed = true) };
}

/** A process whose first call has had a POST with an unknown outcome. */
async function afterLostPost(era: Era, waitSeconds = 100) {
  const lost = await lostPostFake();
  const factory = processFor(lost.fake, waitSeconds);
  const first = await ask(era, lost.fake, factory);
  expectFailure(first.result, START_UNKNOWN);
  expect(postCount(first.routes)).toBe(1);
  return { ...lost, factory };
}

describe.each(ERAS)('requests of the calls after an unknown POST outcome over the %s protocol', (era) => {
  it('run_agent_on_pr that is given the run which showed up later', async () => {
    const { fake, factory, show } = await afterLostPost(era);
    show();

    const second = await ask(era, fake, factory);
    expect(payloadOf(second.result)).toMatchObject({ status: 'done', run_id: NEW_RUN, reuse: 'recovered' });
    expect(postCount(second.routes), 'a second paid run').toBe(0);
  });

  it('run_agent_on_pr that joins the run which showed up still running, and polls it', async () => {
    const { fake, factory, state, show } = await afterLostPost(era, 20);
    state.status = 'running';
    show();

    const second = await ask(era, fake, factory);
    expect(payloadOf(second.result)).toMatchObject({ status: 'running', run_id: NEW_RUN, reuse: 'active' });
    expect(postCount(second.routes), 'a second paid run').toBe(0);
    expect(second.routes.filter((route) => route === 'GET /pulls/:id/runs').length, 'no poll').toBeGreaterThan(1);
  });

  it('get_findings that reads the run which showed up later', async () => {
    const { fake, factory, show } = await afterLostPost(era);
    show();

    const read = await ask(era, fake, factory, READ, { ...ARGS, run_id: NEW_RUN });
    expect(payloadOf(read.result)).toMatchObject({ status: 'done', run_id: NEW_RUN });
  });

  it('run_agent_on_pr made afterwards, which asks again with one POST when no run has shown up', async () => {
    const { fake, factory } = await afterLostPost(era);

    const second = await ask(era, fake, factory);
    expectFailure(second.result, START_UNKNOWN);
    expect(postCount(second.routes)).toBe(1);
  });

  it('two calls at once, one of which waits for the other and sends no POST', async () => {
    const { fake } = await lostPostFake({ afterMs: 300 });
    const factory = processFor(fake);
    const run = async () => call(await connect(era, factory), RUN, { ...RUN_ARGS });

    for (const result of await Promise.all([run(), run()])) expectFailure(result, START_UNKNOWN);
    // The requests of calls that overlap cannot be told apart: one POST is allowed for both.
    expect(violations(RUN, 1, fake.requests)).toEqual([]);
    expect(postsOf(requestsOf(fake))).toHaveLength(1);
  });
});

/** A fake on which a run made elsewhere is running on the first read and then has the status `end`. */
async function foreignFake(end: string): Promise<FakeApi> {
  const fake = await started(runFake());
  let reads = 0;
  return fake.on(
    'GET /pulls/:id/runs',
    json(() => ({ body: [runRow({ run_id: FOREIGN_RUN, status: ++reads > 1 ? end : 'running', blockers: null })] })),
  );
}

describe.each(ERAS)('requests of run_agent_on_pr when it joins a run over the %s protocol', (era) => {
  it.each([
    ['fails', 'failed', RUN_FAILED],
    ['has a status that stays unknown', 'queued', STATUS_UNKNOWN],
  ])('made elsewhere, which then %s', async (_name, end, text) => {
    const fake = await foreignFake(end);

    const joined = await ask(era, fake, processFor(fake, 20));
    expectFailure(joined.result, text);
    expect(postCount(joined.routes), 'a paid run').toBe(0);
    expect(joined.routes.filter((route) => route === 'GET /pulls/:id/runs').length, 'no poll').toBeGreaterThan(1);
  });

  it.each(['stays running', 'finishes'])('that an earlier call of the process started, and that %s', async (end) => {
    const { fake, state } = await liveRuns();
    fakes.push(fake);
    const factory = processFor(fake, 20);
    const first = await ask(era, fake, factory);
    expect(payloadOf(first.result)).toMatchObject({ status: 'running', run_id: NEW_RUN, reuse: 'none' });
    expect(postCount(first.routes)).toBe(1);

    const from = fake.requests.length;
    const joining = ask(era, fake, factory);
    // It is joined by the first read of the runs. It finishes only after that.
    await vi.waitFor(() => expect(fake.requests.slice(from).map(normalize)).toContain('GET /pulls/:id/runs'), {
      interval: 5,
      timeout: 2000,
    });
    if (end === 'finishes') state.status = 'done';
    const second = await joining;
    const status = end === 'finishes' ? 'done' : 'running';
    expect(payloadOf(second.result)).toMatchObject({ status, run_id: NEW_RUN, reuse: 'active' });
    expect(postCount(second.routes), 'a second paid run').toBe(0);
  });
});

/** Calls the tool with a request timeout of the client, which must end the call once `reached` holds. */
async function timedOut(
  era: Era,
  factory: Factory,
  tool: string,
  args: object,
  reached: () => void,
): Promise<void> {
  const session = await connect(era, factory);
  await getTool(session, tool);
  const outcome = session.client.callTool({ name: tool, arguments: { ...args } }, { timeout: 700 }).then(
    () => 'answered',
    (error: unknown) => String((error as Error).message),
  );
  await vi.waitFor(reached, { timeout: 2000 });
  expect(await outcome).toMatch(/timed out/i);
}

describe.each(ERAS)('requests of run_agent_on_pr when the client times out over the %s protocol', (era) => {
  it.each([
    ['the POST is out', 1500],
    ['the call waits for its run', 0],
  ])('while %s: one POST with the agent id and no route outside the allowlist', { timeout: 15_000 }, async (_name, postMs) => {
    const { fake } = await liveRuns({ postMs });
    fakes.push(fake);
    const factory = createServerFactory({ apiUrl: fake.url });
    await timedOut(era, factory, RUN, RUN_ARGS, () => expect(postsOf(requestsOf(fake))).toHaveLength(1));
    // Longer than the 3 s between two polls, so that a poll of a call still alive is compared too.
    await pause(3500);

    expect(violations(RUN, 1, fake.requests)).toEqual([]);
    expect(fake.requests.map(normalize).slice(0, 6)).toEqual([...BEFORE_POST, POST]);
    expect(postsOf(requestsOf(fake)), 'paid runs').toEqual([`POST /pulls/${PULL_ID}/review`]);
  });
});

describe.each(ERAS)('requests of a read tool when the client times out over the %s protocol', (era) => {
  const CONVENTIONS_READS = ['GET /repos', 'GET /repos/:id/conventions'];
  it.each([
    ['list_agents', 'GET /agents', {}, ['GET /agents']],
    ['get_conventions', 'GET /repos', { repo: ARGS.repo }, CONVENTIONS_READS.slice(0, 1)],
    ['get_conventions', 'GET /repos/:id/conventions', { repo: ARGS.repo }, CONVENTIONS_READS],
  ])('%s with no answer to %s', async (tool, held, args, sent) => {
    const fake = await started(
      new FakeApi()
        .on('GET /repos', { json: apiRepos })
        .on('GET /repos/:id/conventions', { json: apiConventions }),
    );
    fake.on(held, { handler: () => {} });
    const factory = createServerFactory({ apiUrl: fake.url });
    await timedOut(era, factory, tool, args, () => expect(fake.requests).toHaveLength(sent.length));
    await pause(300);

    expect(violations(tool, 1, fake.requests)).toEqual([]);
    expect(fake.requests.map(normalize)).toEqual(sent);
  });
});
