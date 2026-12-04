/**
 * A fake API for tests of the composed server, which uses the real clock. A POST
 * starts a run that is listed once the POST has been answered and has whatever
 * status the test gives it, so no test has to wait for a run to finish.
 */
import { securityReviewer, SECURITY_ID } from '../fixtures/agents.js';
import { requestsOf, runRow, runUuid } from '../fixtures/history.js';
import { PULL_ID } from '../fixtures/reads.js';
import { FakeApi } from '../fake-api.js';
import { json, NEW_RUN, newReview, NEXT_RUN, OLD_RUN, postsOf, runFake } from './run-agent.js';

export const STARTED_AT = '2026-12-02T09:30:00.000Z';

export async function liveRuns({ postMs = 0 } = {}) {
  const fake: FakeApi = await runFake({ reviews: [newReview(NEW_RUN), newReview(NEXT_RUN)] }).start();
  /** The status of every run started here. */
  const state = { status: 'running' };
  const listed: string[] = [];
  let posts = 0;
  const row = { agent_id: SECURITY_ID, agent_name: securityReviewer.name };
  fake
    .on('POST /pulls/:id/review', {
      handler: (_req, res) => {
        const runId = posts++ === 0 ? NEW_RUN : runUuid(100 + posts - 1);
        setTimeout(() => {
          listed.push(runId);
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ pr_id: PULL_ID, runs: [{ ...row, run_id: runId }], reviews: [] }));
        }, postMs);
      },
    })
    .on(
      'GET /pulls/:id/runs',
      json(() => {
        const old = runRow({ run_id: OLD_RUN, ran_at: '2026-11-01T00:00:00.000Z' });
        const done = state.status === 'done';
        const mine = listed.map((run_id) =>
          runRow({ run_id, status: state.status, ran_at: STARTED_AT, blockers: done ? 2 : null }),
        );
        return { body: [old, ...mine] };
      }),
    );
  /** How many POSTs have arrived, and how many runs are listed. */
  return { fake, state, posts: () => postsOf(requestsOf(fake)).length, listed: () => listed.length };
}
