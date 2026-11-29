import type { FastifyInstance } from 'fastify';
import type { Skill, SkillStats, SkillVersion } from '@devdigest/shared';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { DEFAULT_WORKSPACE_NAME, seed } from '../src/db/seed.js';
import * as t from '../src/db/schema.js';
import { loadConfig } from '../src/platform/config.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';

const suite = (await dockerAvailable()) ? describe : describe.skip;
const initial = { name: 'Test cases', description: 'Check tests for missing branches.', type: 'rubric', body: '# Initial rules\n' };

suite('Skills catalog, body history, and run statistics', () => {
  let pg: PgFixture;
  let app: FastifyInstance;
  let workspaceId: string;
  let foreignWorkspaceId: string;

  beforeAll(async () => {
    pg = await startPg();
    const { db } = pg.handle;
    await seed(db);
    const [workspace] = await db.select().from(t.workspaces).where(eq(t.workspaces.name, DEFAULT_WORKSPACE_NAME));
    const [foreign] = await db.insert(t.workspaces).values({ name: 'other skills workspace' }).returning();
    workspaceId = workspace!.id;
    foreignWorkspaceId = foreign!.id;
    app = await buildApp({ config: loadConfig({ ...process.env, NODE_ENV: 'test' }), db });
  });

  afterAll(async () => {
    await app?.close();
    await pg?.stop();
  });

  async function create(payload = initial) {
    const response = await app.inject({ method: 'POST', url: '/skills', payload });
    expect(response.statusCode, response.body).toBe(201);
    return response.json<Skill>();
  }

  async function getVersions(id: string) {
    const response = await app.inject({ method: 'GET', url: `/skills/${id}/versions` });
    expect(response.statusCode, response.body).toBe(200);
    return response.json<SkillVersion[]>();
  }

  async function stats(id: string) {
    const response = await app.inject({ method: 'GET', url: `/skills/${id}/stats` });
    expect(response.statusCode, response.body).toBe(200);
    return response.json<SkillStats>();
  }

  it('keeps the catalog workspace-wide and rejects cross-workspace reads and writes', async () => {
    const created = await create();
    const { db } = pg.handle;
    const [foreign] = await db.insert(t.skills).values({
      workspaceId: foreignWorkspaceId, name: 'Private', description: 'Private rules', body: 'Private body', type: 'custom', source: 'manual',
    }).returning();
    await db.insert(t.skillVersions).values({ skillId: foreign!.id, version: 1, body: foreign!.body });

    const all = (await app.inject({ method: 'GET', url: '/skills' })).json<Skill[]>();
    expect(all).toContainEqual(created);
    expect(all.map((skill) => skill.id)).not.toContain(foreign!.id);
    const ownPath = `/skills/${created.id}`;
    expect((await app.inject({ method: 'GET', url: ownPath })).json()).toEqual(created);
    const disabled = await app.inject({ method: 'PATCH', url: ownPath, payload: { enabled: false } });
    expect(disabled.json()).toMatchObject({ enabled: false, version: 1 });

    const foreignPath = `/skills/${foreign!.id}`;
    for (const url of [foreignPath, `${foreignPath}/versions`, `${foreignPath}/stats`]) {
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(404);
    }
    expect((await app.inject({ method: 'PATCH', url: foreignPath, payload: { enabled: false } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: `${foreignPath}/versions/1/restore` })).statusCode).toBe(404);
    expect((await app.inject({ method: 'DELETE', url: foreignPath })).statusCode).toBe(404);

    expect((await app.inject({ method: 'DELETE', url: ownPath })).json()).toEqual({ ok: true });
    expect((await app.inject({ method: 'GET', url: ownPath })).statusCode).toBe(404);
    expect(await db.select().from(t.skillVersions).where(eq(t.skillVersions.skillId, created.id))).toEqual([]);
  });

  it('requires an import description at the API and preserves source and exact Markdown', async () => {
    const payload = { ...initial, source: 'imported_file', body: '  # Imported\n\n' };
    for (const description of ['', '  ']) {
      const rejected = await app.inject({ method: 'POST', url: '/skills', payload: { ...payload, description } });
      expect(rejected.statusCode).toBe(422);
    }
    const { description: _description, ...withoutDescription } = payload;
    expect((await app.inject({ method: 'POST', url: '/skills', payload: withoutDescription })).statusCode).toBe(422);
    const tooLarge = await app.inject({ method: 'POST', url: '/skills', payload: { ...payload, body: 'a'.repeat(65_537) } });
    expect(tooLarge.statusCode).toBe(422);

    const imported = await create(payload);
    expect(imported).toMatchObject({ source: 'imported_file', body: payload.body, version: 1 });
    expect(await getVersions(imported.id)).toEqual([
      { version: 1, body: payload.body, created_at: expect.any(String) },
    ]);
  });

  it('stores snapshots only for body changes and restores an earlier body as v3', async () => {
    const created = await create();
    const path = `/skills/${created.id}`;
    const v2 = await app.inject({ method: 'PATCH', url: path, payload: { body: '# Updated rules' } });
    expect(v2.statusCode, v2.body).toBe(200);
    expect(v2.json()).toMatchObject({ version: 2, body: '# Updated rules' });
    const metadata = await app.inject({ method: 'PATCH', url: path, payload: { name: 'Renamed', body: '# Updated rules' } });
    expect(metadata.json()).toMatchObject({ version: 2, name: 'Renamed' });
    expect((await app.inject({ method: 'POST', url: `${path}/versions/99/restore` })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: `${path}/versions/2e0/restore` })).statusCode).toBe(422);

    const restored = await app.inject({ method: 'POST', url: `${path}/versions/1/restore` });
    expect(restored.statusCode, restored.body).toBe(200);
    expect(restored.json()).toMatchObject({ version: 3, body: initial.body, name: 'Renamed' });
    expect((await app.inject({ method: 'GET', url: path })).json()).toEqual(restored.json());
    expect((await getVersions(created.id)).map(({ version, body }) => [version, body])).toEqual([
      [3, initial.body], [2, '# Updated rules'], [1, initial.body],
    ]);
  });

  it('rolls back the current row when snapshot creation fails', async () => {
    const created = await create();
    const { db } = pg.handle;
    await db.execute(sql`
      create function reject_fixture_skill_snapshot() returns trigger language plpgsql as $$
      begin
        if new.body = 'fixture rejects this body' then raise exception 'forced snapshot failure'; end if;
        return new;
      end $$
    `);
    await db.execute(sql`
      create trigger reject_fixture_skill_snapshot before insert on skill_versions
      for each row execute function reject_fixture_skill_snapshot()
    `);
    try {
      const rejectedBody = 'fixture rejects this body';
      const rejectedCreate = await app.inject({
        method: 'POST', url: '/skills', payload: { ...initial, name: 'Rolled back creation', body: rejectedBody },
      });
      expect(rejectedCreate.statusCode).toBe(500);
      expect(await db.select().from(t.skills).where(eq(t.skills.name, 'Rolled back creation'))).toEqual([]);
      const failedUpdate = await app.inject({
        method: 'PATCH', url: `/skills/${created.id}`, payload: { name: 'Rolled back edit', body: rejectedBody },
      });
      expect(failedUpdate.statusCode).toBe(500);
      expect((await app.inject({ method: 'GET', url: `/skills/${created.id}` })).json()).toEqual(created);
      expect(await getVersions(created.id)).toEqual([{ version: 1, body: initial.body, created_at: expect.any(String) }]);
    } finally {
      await db.execute(sql`drop trigger reject_fixture_skill_snapshot on skill_versions`);
      await db.execute(sql`drop function reject_fixture_skill_snapshot()`);
    }
  });

  it('serializes simultaneous edits and gives each body its own version', async () => {
    const created = await create();
    const results = await Promise.all(['# One body', '# Another body'].map((body) => app.inject({
      method: 'PATCH', url: `/skills/${created.id}`, payload: { body },
    })));
    for (const result of results) expect(result.statusCode, result.body).toBe(200);
    const patches = results.map((result) => result.json<Skill>()).sort((a, b) => b.version - a.version);
    expect(patches.map(({ version }) => version)).toEqual([3, 2]);
    const versions = await getVersions(created.id);
    expect(versions.map(({ version, body }) => ({ version, body }))).toEqual([
      ...patches.map(({ version, body }) => ({ version, body })),
      { version: 1, body: initial.body },
    ]);
  });

  it('attributes recent completed runs and decided findings by stable ID across edits and multiple skills', async () => {
    const { db } = pg.handle;
    const first = await create();
    const second = await create({ ...initial, name: 'Another skill' });
    const unused = await create({ ...initial, name: 'Unused skill' });
    const [agent] = await db.insert(t.agents).values({
      workspaceId, name: 'Linked reviewer', enabled: false, model: 'gpt-4o-mini', provider: 'openai', systemPrompt: 'Review.',
    }).returning();
    await db.insert(t.agentSkills).values({ agentId: agent!.id, skillId: first.id, enabled: true });
    const [repo] = await db.insert(t.repos).values({ workspaceId, owner: 'test', name: 'skills', fullName: 'test/skills' }).returning();
    const [pull] = await db.insert(t.pullRequests).values({
      workspaceId, repoId: repo!.id, number: 1, title: 'Skills stats', author: 'fixture', branch: 'main', base: 'main', headSha: 'fixture',
    }).returning();
    const firstUsed = { id: first.id, name: first.name, version: 1 };
    const secondUsed = { id: second.id, name: second.name, version: 1 };
    const thirtyOneDaysAgo = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
    const runs = await db.insert(t.agentRuns).values([
      { workspaceId, status: 'done', skillsUsed: [firstUsed] },
      { workspaceId, status: 'done', skillsUsed: null },
      { workspaceId, status: 'done', skillsUsed: [firstUsed, secondUsed, firstUsed] },
      ...Array.from({ length: 5 }, () => ({ workspaceId, status: 'done' })),
      { workspaceId, status: 'done', ranAt: thirtyOneDaysAgo, skillsUsed: [firstUsed] },
      { workspaceId, status: 'failed', skillsUsed: [firstUsed] },
      { workspaceId: foreignWorkspaceId, status: 'done', skillsUsed: [firstUsed] },
    ]).returning({ id: t.agentRuns.id });
    const reviewRows = await db.insert(t.reviews).values([...runs.slice(0, 3), ...runs.slice(8, 10)].map(({ id }) => ({
      workspaceId, prId: pull!.id, runId: id, kind: 'review' as const,
    }))).returning({ id: t.reviews.id });
    const finding = { file: 'tests.ts', startLine: 1, endLine: 1, severity: 'WARNING', title: 'Test finding', rationale: 'Fixture', confidence: 1 };
    await db.insert(t.findings).values([
      { ...finding, reviewId: reviewRows[0]!.id, category: 'bug', acceptedAt: new Date() },
      { ...finding, reviewId: reviewRows[0]!.id, category: 'test', acceptedAt: new Date() },
      { ...finding, reviewId: reviewRows[1]!.id, category: 'security' },
      { ...finding, reviewId: reviewRows[2]!.id, category: 'bug', dismissedAt: new Date() },
      { ...finding, reviewId: reviewRows[2]!.id, category: 'test' },
      { ...finding, reviewId: reviewRows[3]!.id, category: 'security' },
      { ...finding, reviewId: reviewRows[4]!.id, category: 'security' },
    ]);

    const renamed = await app.inject({ method: 'PATCH', url: `/skills/${first.id}`, payload: { name: 'Renamed', body: '# Changed' } });
    expect(renamed.json()).toMatchObject({ version: 2, name: 'Renamed' });
    const firstStats = await stats(first.id);
    expect(firstStats).toEqual({
      used_by: 1, agents: [{ id: agent!.id, name: agent!.name, enabled: true }],
      runs_30d: 2, workspace_runs_30d: 8, findings_30d: 4, accepted_30d: 2, decided_30d: 3,
      categories: [{ category: 'bug', count: 2 }, { category: 'test', count: 2 }],
    });
    const summaries = await app.inject('/skills/summaries');
    expect(summaries.statusCode, summaries.body).toBe(200);
    const { agents: _agents, categories: _categories, ...firstMetrics } = firstStats;
    expect(summaries.json().find((entry: { id: string }) => entry.id === first.id))
      .toEqual({ id: first.id, ...firstMetrics });

    await app.inject({ method: 'PATCH', url: `/skills/${first.id}`, payload: { enabled: false } });
    expect(await stats(first.id)).toEqual({ ...firstStats, used_by: 0 });
    expect((await app.inject('/skills/summaries')).json().find((entry: { id: string }) => entry.id === first.id))
      .toEqual({ id: first.id, ...firstMetrics, used_by: 0 });
    expect(await stats(second.id)).toEqual({
      used_by: 0, agents: [], runs_30d: 1, workspace_runs_30d: 8, findings_30d: 2, accepted_30d: 0, decided_30d: 1,
      categories: [{ category: 'bug', count: 1 }, { category: 'test', count: 1 }],
    });
    expect(await stats(unused.id)).toEqual({
      used_by: 0, agents: [], runs_30d: 0, workspace_runs_30d: 8, findings_30d: 0, accepted_30d: 0, decided_30d: 0, categories: [],
    });
  });
});
