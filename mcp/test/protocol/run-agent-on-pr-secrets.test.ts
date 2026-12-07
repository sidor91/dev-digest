/**
 * What `run_agent_on_pr` must withhold and must keep, through a real client in
 * both protocol eras. Expected values come from plan section 5 (secrets) and
 * criterion C20. The replacement for a free text that holds a secret is the one
 * that the finished reply gives its head fields.
 */
import { format } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { createServerFactory } from '../../src/composition.js';
import type { FakeApi } from '../fake-api.js';
import { SECURITY_ID } from '../fixtures/agents.js';
import { ARGS, findingRow, runRow } from '../fixtures/history.js';
import { recordedFindings } from '../fixtures/recorded-findings.js';
import { liveRuns } from '../support/live-runs.js';
import { call, closeSessions, connect, ERAS, type Era, type ToolResult } from '../support/protocol.js';
import { expectNoTrace, limited, payloadOf } from '../support/results.js';
import { json, NEW_RUN, newReview, runAgentServer, runFake } from '../support/run-agent.js';
import { SECRETS } from '../support/secrets.js';

const WITHHELD_TEXT = 'Withheld: possible secret. Open DevDigest Studio.';
const NEXT_WHILE_RUNNING = 'Call get_findings with the same repo and pr and this run_id. Do not start another run.';
const RUN_ARGS = { ...ARGS, agent: SECURITY_ID } as const;
/** `ran_at` is a free string of the API. This one holds the whole corpus. */
const RAN_AT = Object.values(SECRETS)
  .map((secret) => secret.text)
  .join(' ');

let log: MockInstance<typeof console.error>;
let stderr: MockInstance<typeof process.stderr.write>;
const fakes: FakeApi[] = [];
beforeEach(() => {
  log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await closeSessions();
  await Promise.all(fakes.splice(0).map((f) => f.close()));
});

/** Nothing of any secret in the results or on stderr. */
function expectClean(...results: ToolResult[]): void {
  const written = [
    ...log.mock.calls.map((args) => format(...args)),
    ...stderr.mock.calls.map(([chunk]) => String(chunk)),
  ].join('\n');
  expectNoTrace(`${JSON.stringify(results)}\n${written}`, ...Object.values(SECRETS));
}

/**
 * The composed server with a run that this process started and has not
 * delivered: its first call ended while the run was still running. After that,
 * `state.next` gives the statuses of the next reads of the runs, and every
 * later read shows `state.status`.
 */
async function undeliveredRun(era: Era) {
  const { fake, posts } = await liveRuns();
  fakes.push(fake);
  const state = { status: 'running', next: [] as string[] };
  fake.on(
    'GET /pulls/:id/runs',
    json(() => {
      if (posts() === 0) return { body: [] };
      const status = state.next.shift() ?? state.status;
      const blockers = status === 'done' ? 2 : null;
      return { body: [runRow({ run_id: NEW_RUN, status, ran_at: RAN_AT, blockers })] };
    }),
  );
  const factory = createServerFactory({ apiUrl: fake.url, waitSeconds: 2 });
  const ask = async () => call(await connect(era, factory), 'run_agent_on_pr', { ...RUN_ARGS });
  const first = await ask();
  expect(payloadOf(first)).toMatchObject({ status: 'running', run_id: NEW_RUN, reuse: 'none' });
  return { state, posts, ask, first };
}

describe.each(ERAS)('run_agent_on_pr and secrets over the %s protocol', (era) => {
  it('withholds a start time with a secret in the running reply of a recovered run', { timeout: 15_000 }, async () => {
    const { state, posts, ask, first } = await undeliveredRun(era);
    // A status that is not `running` keeps the run from being joined as active.
    state.next = ['queued'];

    const result = await ask();

    expect(posts(), 'a second paid run').toBe(1);
    const payload = payloadOf(result);
    expect(payload).toMatchObject({ status: 'running', run_id: NEW_RUN, reuse: 'recovered' });
    expect(payload).toStrictEqual({
      status: 'running',
      run_id: NEW_RUN,
      reuse: 'recovered',
      started_at: WITHHELD_TEXT,
      next: NEXT_WHILE_RUNNING,
    });
    expectClean(first, result);
  });

  it('withholds the same start time in the finished reply of a recovered run', { timeout: 15_000 }, async () => {
    const { state, posts, ask, first } = await undeliveredRun(era);
    state.status = 'done';

    const result = await ask();

    expect(posts(), 'a second paid run').toBe(1);
    expect(payloadOf(result)).toMatchObject({
      status: 'done', run_id: NEW_RUN, reuse: 'recovered', started_at: WITHHELD_TEXT,
    });
    expectClean(first, result);
  });

  it('keeps the text of the recorded findings, although their kind is secret_leak', async () => {
    // Descending confidence keeps the findings in this order.
    const findings = recordedFindings.map((recorded, i) => findingRow({ ...recorded, confidence: 0.9 - i / 100 }));
    expect(findings.map((finding) => finding.kind)).toEqual(Array(6).fill('secret_leak'));
    const fake = runFake({ reviews: [newReview(NEW_RUN, { findings })] });
    fakes.push(await fake.start());

    const result = await call(await connect(era, runAgentServer(fake.url)), 'run_agent_on_pr', { ...RUN_ARGS });

    const payload = payloadOf(result);
    expect(payload).toMatchObject({ status: 'done', run_id: NEW_RUN, total: 6, omitted: 0 });
    // This reply has no reasons or fixes, but a secret in one would hide the title.
    expect(payload.findings).toStrictEqual(
      recordedFindings.map((recorded) => ({
        severity: 'CRITICAL',
        category: 'security',
        file: recorded.file,
        lines: '12-14',
        title: limited(recorded.title, 160),
      })),
    );
  });
});
