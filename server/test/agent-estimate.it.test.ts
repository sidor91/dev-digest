import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { buildApp } from '../src/app.js';
import { MockGitClient, MockGitHubClient } from '../src/adapters/mocks.js';
import { agentRuns, pullRequests, workspaces } from '../src/db/schema.js';
import { seed } from '../src/db/seed.js';
import { loadConfig } from '../src/platform/config.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';

const hasDocker = await dockerAvailable();

/**
 * AC-42, AC-43 (SPEC-2026-12-17-multi-agent-review): `GET /agents` estimates
 * each agent's time and cost from its last 10 `done` studio runs
 * (`source = local`) in the workspace, on any pull request.
 */
describe.skipIf(!hasDocker)('agent time and cost estimate in GET /agents', () => {
  let pg: PgFixture;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let workspaceId: string;

  beforeAll(async () => {
    pg = await startPg();
    ({ workspaceId } = await seed(pg.handle.db));
    app = await buildApp({
      config: loadConfig({ ...process.env, NODE_ENV: 'test' }),
      db: pg.handle.db,
      overrides: { git: new MockGitClient(), github: new MockGitHubClient() },
    });
  });

  afterAll(async () => {
    await app?.close();
    await pg?.stop();
  });

  async function createAgent(name: string): Promise<string> {
    const created = await app.inject({
      method: 'POST', url: '/agents', payload: {
        name, provider: 'openrouter', model: 'model', system_prompt: 'Review the diff.',
      },
    });
    expect(created.statusCode).toBe(201);
    return created.json<{ id: string }>().id;
  }

  async function listedEstimate(agentId: string): Promise<unknown> {
    const response = await app.inject('/agents');
    expect(response.statusCode).toBe(200);
    const agent = response.json<Array<{ id: string; estimate?: unknown }>>().find((item) => item.id === agentId);
    return agent?.estimate;
  }

  it('uses the last 10 local done runs on any pull request and ignores CI, failed and other-workspace runs', async () => {
    const db = pg.handle.db;
    const agentId = await createAgent('Estimate fixture');
    const [seeded] = await db.select().from(pullRequests).where(eq(pullRequests.workspaceId, workspaceId)).limit(1);
    const [second] = await db.insert(pullRequests).values({
      workspaceId, repoId: seeded!.repoId, number: 9001, title: 'Second estimate PR', author: 'fixture',
      branch: 'feat/estimate', base: 'main', headSha: 'f00d', status: 'needs_review',
    }).returning();
    const [other] = await db.insert(workspaces).values({ name: 'estimate neighbor' }).returning();
    const base = Date.UTC(2026, 0, 1);
    const at = (minute: number) => new Date(base + minute * 60_000);

    // Twelve local done runs alternate between two PRs. The two oldest (minutes
    // 0 and 1) fall outside the last 10. Of the newest 10 (durations 1000..10000
    // ms), only the odd minutes have a known cost: 1, 2, 3, 4, 5.
    await db.insert(agentRuns).values(Array.from({ length: 12 }, (_, minute) => ({
      workspaceId,
      agentId,
      prId: minute % 2 === 0 ? seeded!.id : second!.id,
      status: 'done',
      source: 'local' as const,
      ranAt: at(minute),
      durationMs: minute < 2 ? 1_000_000 : (minute - 1) * 1000,
      costUsd: minute < 2 ? 100 : minute % 2 === 1 ? (minute - 1) / 2 : null,
    })));
    // Newer runs that must not count: a CI run, a failed run and a run of the
    // same agent id recorded in another workspace.
    const outlier = { agentId, status: 'done', source: 'local' as const, durationMs: 1_000_000, costUsd: 1000 };
    await db.insert(agentRuns).values([
      { ...outlier, workspaceId, prId: seeded!.id, source: 'ci' as const, ranAt: at(20) },
      { ...outlier, workspaceId, prId: seeded!.id, status: 'failed', ranAt: at(21) },
      { ...outlier, workspaceId: other!.id, prId: null, ranAt: at(22) },
    ]);

    // AC-42: time is the median of 1000..10000 ms (5500), cost the median of the
    // five known costs (3), over the 10 runs used.
    expect(await listedEstimate(agentId)).toEqual({ duration_ms: 5500, cost_usd: 3, runs_used: 10 });
  });

  it('has no estimate for an agent without a done run', async () => {
    const db = pg.handle.db;
    const agentId = await createAgent('No history fixture');
    await db.insert(agentRuns).values({ workspaceId, agentId, status: 'failed', source: 'local', durationMs: 500 });

    // AC-43: an agent with no `done` run has "no estimate".
    expect(await listedEstimate(agentId)).toBeNull();
  });

  it('gives a time estimate without a cost when no counted run has a known cost', async () => {
    const db = pg.handle.db;
    const agentId = await createAgent('Unpriced fixture');
    await db.insert(agentRuns).values([
      { workspaceId, agentId, status: 'done', source: 'local', durationMs: 1000, costUsd: null },
      { workspaceId, agentId, status: 'done', source: 'local', durationMs: 3000, costUsd: null },
    ]);

    // AC-43: the time estimate stays and the cost is unknown.
    expect(await listedEstimate(agentId)).toEqual({ duration_ms: 2000, cost_usd: null, runs_used: 2 });
  });
});
