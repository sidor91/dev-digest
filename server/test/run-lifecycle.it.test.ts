import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { startPg, dockerAvailable, type PgFixture } from './helpers/pg.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/platform/config.js';
import { seed } from '../src/db/seed.js';
import { MockLLMProvider, MockEmbedder, MockGitClient, MockSecretsProvider } from '../src/adapters/mocks.js';
import * as t from '../src/db/schema.js';
import { ReviewRepository } from '../src/modules/reviews/repository.js';
import { completeAgentRun, createReviewQueue } from '../src/modules/reviews/repository/run.repo.js';

const hasDocker = await dockerAvailable();
const d = hasDocker ? describe : describe.skip;

const config = () => loadConfig({ ...process.env, NODE_ENV: 'test' } as NodeJS.ProcessEnv);

let repoSeq = 0;

d('run lifecycle storage: queued runs, finish time and the restart sweep (Testcontainers pg)', () => {
  let pg: PgFixture;
  let db: PgFixture['handle']['db'];
  let workspaceId: string;

  beforeAll(async () => {
    pg = await startPg();
    db = pg.handle.db;
    await seed(db);
    const [ws] = await db.select().from(t.workspaces);
    workspaceId = ws!.id;
  });
  afterAll(async () => {
    await pg?.stop();
  });

  function app() {
    return buildApp({
      config: config(),
      db,
      overrides: {
        secrets: new MockSecretsProvider(),
        embedder: new MockEmbedder(),
        git: new MockGitClient({ diff: '' }),
        llm: { openai: new MockLLMProvider('openai', { structured: {} }) },
      },
    });
  }

  async function pull() {
    const name = `lifecycle-${repoSeq++}`;
    const [repo] = await db.insert(t.repos)
      .values({ workspaceId, owner: 'acme', name, fullName: `acme/${name}` })
      .returning();
    const [pr] = await db.insert(t.pullRequests).values({
      workspaceId, repoId: repo!.id, number: 7, title: 'Lifecycle', author: 'a', branch: 'b', base: 'main',
      headSha: 'abc', additions: 0, deletions: 0, filesCount: 0, status: 'needs_review',
    }).returning();
    return pr!;
  }

  async function run(prId: string, status: string) {
    const [row] = await db.insert(t.agentRuns).values({ workspaceId, prId, status }).returning();
    return row!;
  }

  async function read(id: string) {
    const [row] = await db.select().from(t.agentRuns).where(eq(t.agentRuns.id, id));
    return row!;
  }

  it('marks runs left queued or running as failed with the restart reason and a finish time when the API starts', async () => {
    const pr = await pull();
    const queued = await run(pr.id, 'queued');
    const running = await run(pr.id, 'running');
    const done = await run(pr.id, 'done');

    const api = await app();
    try {
      // AC-17 and AC-74: a queued and a running run of an earlier process both end failed with the restart reason.
      for (const id of [queued.id, running.id]) {
        expect(await read(id)).toMatchObject({
          status: 'failed', error: 'Interrupted by an API restart', finishedAt: expect.any(Date),
        });
      }
      // A finished run is left as it was.
      expect(await read(done.id)).toMatchObject({ status: 'done', error: null, finishedAt: null });
    } finally {
      await api.close();
    }
  });

  it('starts the first 4 runs of a launch and queues the rest, in request order', async () => {
    const pr = await pull();
    const agents = await db.insert(t.agents).values(Array.from({ length: 6 }, (_, i) => ({
      workspaceId, name: `Lifecycle ${repoSeq}-${i}`, provider: 'openai' as const, model: 'gpt-4.1', systemPrompt: 's',
    }))).returning();
    const targets = agents.map(({ id }) => ({ id, provider: 'openai', model: 'gpt-4.1' }));

    const launch = await createReviewQueue(db)(workspaceId, pr.id, targets);

    // A 6-agent launch reports 4 running and then 2 queued runs, in request order.
    expect(launch!.queued.map(({ status }) => status))
      .toEqual(['running', 'running', 'running', 'running', 'queued', 'queued']);
    const rows = await db.select().from(t.agentRuns)
      .where(inArray(t.agentRuns.id, launch!.queued.map(({ runId }) => runId)));
    const byId = new Map(rows.map((row) => [row.id, row]));
    // The stored rows carry the same statuses as the launch reports.
    expect(launch!.queued.map(({ runId }) => byId.get(runId)!.status))
      .toEqual(['running', 'running', 'running', 'running', 'queued', 'queued']);

    const single = await createReviewQueue(db)(workspaceId, pr.id, targets.slice(0, 1));
    // A single-agent launch starts running at once.
    expect(single!.queued.map(({ status }) => status)).toEqual(['running']);
  });

  it('claims a queued run once and refuses a cancelled one', async () => {
    const pr = await pull();
    const repo = new ReviewRepository(db);
    const queued = await run(pr.id, 'queued');
    const cancelled = await run(pr.id, 'cancelled');

    // The first claim moves a queued run to running.
    expect(await repo.claimQueuedRun(queued.id)).toBe(true);
    expect((await read(queued.id)).status).toBe('running');
    // A second claim of the same run gets nothing.
    expect(await repo.claimQueuedRun(queued.id)).toBe(false);
    // A cancelled run is never claimed and stays cancelled.
    expect(await repo.claimQueuedRun(cancelled.id)).toBe(false);
    expect((await read(cancelled.id)).status).toBe('cancelled');
  });

  it('lists a queued run as active, refuses to delete it and cancels it with a finish time', async () => {
    const api = await app();
    try {
      const pr = await pull();
      const queued = await run(pr.id, 'queued');

      // A queued run is one of the PR's active runs.
      expect((await api.inject(`/pulls/${pr.id}/runs/active`)).json())
        .toEqual([expect.objectContaining({ run_id: queued.id })]);
      // A queued run cannot be deleted from the history.
      expect((await api.inject({ method: 'DELETE', url: `/runs/${queued.id}` })).json()).toEqual({ ok: false });
      expect((await read(queued.id)).status).toBe('queued');

      expect((await api.inject({ method: 'POST', url: `/runs/${queued.id}/cancel` })).statusCode).toBe(200);
      // Cancelling a queued run records it as cancelled with a finish time.
      expect(await read(queued.id)).toMatchObject({ status: 'cancelled', finishedAt: expect.any(Date) });
    } finally {
      await api.close();
    }
  });

  it('finishes a queued run only as failed or cancelled and records the finish time', async () => {
    const pr = await pull();
    const completion = { durationMs: 0, tokensIn: 0, tokensOut: 0, findingsCount: 0, grounding: '' };
    const forDone = await run(pr.id, 'queued');
    const forFailed = await run(pr.id, 'queued');
    const forCancelled = await run(pr.id, 'queued');
    const finished = await run(pr.id, 'running');

    // A queued run that never called a model cannot be saved as done.
    expect(await completeAgentRun(db, forDone.id, { ...completion, status: 'done' })).toBe(false);
    expect(await read(forDone.id)).toMatchObject({ status: 'queued', finishedAt: null });
    // A queued run can end failed or cancelled, with a finish time.
    expect(await completeAgentRun(db, forFailed.id, { ...completion, status: 'failed', error: 'x' })).toBe(true);
    expect(await completeAgentRun(db, forCancelled.id, { ...completion, status: 'cancelled' })).toBe(true);
    for (const [id, status] of [[forFailed.id, 'failed'], [forCancelled.id, 'cancelled']] as const) {
      expect(await read(id)).toMatchObject({ status, finishedAt: expect.any(Date) });
    }
    // A running run saved as done gets a finish time too.
    expect(await completeAgentRun(db, finished.id, { ...completion, status: 'done' })).toBe(true);
    expect(await read(finished.id)).toMatchObject({ status: 'done', finishedAt: expect.any(Date) });
  });
});
