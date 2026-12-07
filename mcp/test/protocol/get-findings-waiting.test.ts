/**
 * `get_findings` waiting in real time, through the real composition against the
 * fake API. The timing rules are covered with a fake clock in
 * test/unit/findings.test.ts. Expected values come from plan section 5 and
 * criteria C4, C8 and C21 (the reading part).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServerFactory } from '../../src/composition.js';
import type { FakeApi, Scripted } from '../fake-api.js';
import {
  ARGS,
  historyFake,
  READ_PULLS,
  READ_REPOS,
  READ_RUNS,
  requestsOf,
  reviewRow,
  runRow,
} from '../fixtures/history.js';
import { RUN_ID } from '../fixtures/reads.js';
import { violations } from '../support/allowlist.js';
import { call, closeSessions, connect, ERAS, singleText } from '../support/protocol.js';
import { payloadOf } from '../support/results.js';

const statusUnknown = (runId: string) =>
  `The status of the review run is unknown. If DevDigest is not running, start it with ./scripts/dev.sh. Then call get_findings with run_id ${runId}.`;
const STILL_RUNNING = 'Call get_findings with the same repo and pr and this run_id. Do not start another run.';

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const fakes: FakeApi[] = [];
beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await closeSessions();
  await Promise.all(fakes.splice(0).map((f) => f.close()));
});

const json = (value: () => unknown): Scripted => ({
  handler: (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(value()));
  },
});

/** One run, which stays running until `state.status` says otherwise. */
async function liveRun() {
  const state = { status: 'running' };
  const fake = historyFake()
    .on('GET /pulls/:id/runs', json(() => [runRow({ status: state.status })]))
    .on('GET /pulls/:id/reviews', json(() => (state.status === 'done' ? [reviewRow()] : [])));
  fakes.push(await fake.start());
  const runReads = () => requestsOf(fake).filter((request) => request === READ_RUNS).length;
  return { state, fake, runReads };
}

const WITH_RUN = { ...ARGS, run_id: RUN_ID };

describe.each(ERAS)('get_findings waiting over the %s protocol', (era) => {
  it('polls once after 3 s and returns the review of the finished run', { timeout: 15_000 }, async () => {
    const { state, fake, runReads } = await liveRun();
    fake.on('GET /pulls/:id/runs', json(() => {
      const row = runRow({ status: state.status, blockers: state.status === 'done' ? 2 : null });
      state.status = 'done';
      return [row];
    }));
    const session = await connect(era, createServerFactory({ apiUrl: fake.url, waitSeconds: 20 }));
    const from = performance.now();
    const result = await call(session, 'get_findings', WITH_RUN);
    expect(payloadOf(result)).toMatchObject({ status: 'done', run_id: RUN_ID, blockers: 2, total: 2 });
    expect(performance.now() - from).toBeGreaterThanOrEqual(2900);
    expect(runReads()).toBe(2);
    expect(requestsOf(fake).filter((r) => r === READ_REPOS || r === READ_PULLS)).toHaveLength(2);
    expect(violations('get_findings', 1, fake.requests)).toEqual([]);
  });

  it.each(['queued', null])('says the status is unknown, with the run id, for status %j', async (status) => {
    const { state, fake } = await liveRun();
    state.status = status as string;
    const session = await connect(era, createServerFactory({ apiUrl: fake.url, waitSeconds: 1 }));
    const result = await call(session, 'get_findings', WITH_RUN);
    expect(result.isError).toBe(true);
    expect(result).not.toHaveProperty('structuredContent');
    expect(singleText(result)).toBe(statusUnknown(RUN_ID));
  });

  describe('a client that stops waiting', () => {
    /** Calls with run_id and returns whether the client got an answer or gave up. */
    async function interrupted(how: 'cancels' | 'times out') {
      const live = await liveRun();
      const factory = createServerFactory({ apiUrl: live.fake.url, waitSeconds: 20 });
      const { client } = await connect(era, factory);
      const controller = new AbortController();
      let settled = false;
      const outcome = client
        .callTool(
          { name: 'get_findings', arguments: WITH_RUN },
          how === 'cancels' ? { signal: controller.signal } : { timeout: 700 },
        )
        .then(
          () => 'answered',
          () => 'gave up',
        )
        .finally(() => (settled = true));
      await vi.waitFor(() => expect(live.runReads()).toBeGreaterThanOrEqual(1), { timeout: 2000 });
      if (how === 'cancels') {
        await pause(300);
        expect(settled, 'the call was not waiting').toBe(false);
        controller.abort();
      }
      expect(await outcome).toBe('gave up');
      return { ...live, factory };
    }

    it('by cancelling ends the polling', { timeout: 15_000 }, async () => {
      const { fake } = await interrupted('cancels');
      const sent = fake.requests.length;
      await pause(3500);
      expect(fake.requests).toHaveLength(sent);
    });

    it.each(['cancels', 'times out'] as const)(
      'when it %s reaches the same run with the next call, also after a restart',
      async (how) => {
        const { state, fake, factory } = await interrupted(how);
        const stillActive = await call(await connect(era, factory), 'get_findings', { ...ARGS });
        expect(payloadOf(stillActive)).toStrictEqual({ status: 'running', run_id: RUN_ID, next: STILL_RUNNING });

        state.status = 'done';
        const restarted = createServerFactory({ apiUrl: fake.url, waitSeconds: 20 });
        for (const server of [factory, restarted]) {
          for (const args of [WITH_RUN, ARGS]) {
            const result = await call(await connect(era, server), 'get_findings', { ...args });
            expect(payloadOf(result)).toMatchObject({ status: 'done', run_id: RUN_ID, blockers: 1 });
          }
        }
        expect(violations('get_findings', 6, fake.requests)).toEqual([]);
      },
    );
  });
});
