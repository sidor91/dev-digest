import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { buildApp } from '../src/app.js';
import { MockGitClient, MockGitHubClient } from '../src/adapters/mocks.js';
import { agentRuns, agents, agentVersions, findings, pullRequests, reviews, skills, skillVersions, workspaces } from '../src/db/schema.js';
import { seed } from '../src/db/seed.js';
import { seedTestQualityReviewer } from '../src/db/seed-test-quality.js';
import { loadConfig } from '../src/platform/config.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';

const hasDocker = await dockerAvailable();

describe.skipIf(!hasDocker)('agent skill links with Postgres', () => {
  let pg: PgFixture;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let workspaceId: string;

  beforeAll(async () => {
    pg = await startPg();
    const [first, second] = await Promise.all([seed(pg.handle.db), seed(pg.handle.db)]);
    expect(first).toEqual(second);
    ({ workspaceId } = first);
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

  it('preserves agent switches and order through pause, a failed replacement, and restart of the seed', async () => {
    const catalog = await app.inject('/skills');
    expect(catalog.statusCode).toBe(200);
    const before = catalog.json<{ id: string; name: string }[]>();
    const errors = before.find((skill) => skill.name === 'Error branch coverage')!;
    const mocks = before.find((skill) => skill.name === 'Mock fidelity')!;
    const deterministic = before.find((skill) => skill.name === 'Deterministic tests')!;
    const agentRows = await pg.handle.db.select().from(agents).where(eq(agents.workspaceId, workspaceId));
    const quality = agentRows.find((agent) => agent.name === 'Test Quality Reviewer')!;
    const general = agentRows.find((agent) => agent.name === 'General Reviewer')!;
    const qualityUrl = `/agents/${quality.id}/skills`;
    const generalUrl = `/agents/${general.id}/skills`;
    async function card(id: string) {
      const response = await app.inject('/agents');
      expect(response.statusCode).toBe(200);
      return response.json<Array<{ id: string; enabled_skill_count: number }>>().find((agent) => agent.id === id);
    }
    const toList = (result: Awaited<ReturnType<typeof app.inject>>) =>
      result.json<{ skill_id: string; order: number; enabled: boolean }[]>()
        .map(({ skill_id, order, enabled }) => ({ skill_id, order, enabled }));

    expect(toList(await app.inject(qualityUrl))).toEqual([
      { skill_id: errors.id, order: 0, enabled: true },
      { skill_id: mocks.id, order: 1, enabled: true },
      { skill_id: deterministic.id, order: 2, enabled: true },
    ]);
    expect(await card(quality.id)).toMatchObject({ enabled_skill_count: 3 });
    expect(await card(general.id)).toMatchObject({ enabled_skill_count: 0 });
    const replacement = { links: [
      { skill_id: deterministic.id, enabled: true },
      { skill_id: errors.id, enabled: false },
    ] };
    const expected = replacement.links.map((link, order) => ({ ...link, order }));
    const updated = await app.inject({ method: 'POST', url: qualityUrl, payload: replacement });
    expect(updated.statusCode).toBe(200);
    expect(toList(updated)).toEqual(expected);
    expect(await card(quality.id)).toMatchObject({ enabled_skill_count: 1 });
    const legacyLink = await app.inject({ method: 'POST', url: generalUrl, payload: { skill_id: errors.id } });
    expect(toList(legacyLink)).toEqual([{ skill_id: errors.id, order: 0, enabled: true }]);

    for (const enabled of [false, true]) {
      const changed = await app.inject({ method: 'PATCH', url: `/skills/${errors.id}`, payload: { enabled } });
      expect(changed.statusCode).toBe(200);
      expect(toList(await app.inject(qualityUrl))).toEqual(expected);
      expect(toList(await app.inject(generalUrl))).toEqual(toList(legacyLink));
      expect(await card(general.id)).toMatchObject({ enabled_skill_count: enabled ? 1 : 0 });
      expect(await card(quality.id)).toMatchObject({ enabled_skill_count: 1 });
    }

    const db = pg.handle.db;
    const [other] = await db.insert(workspaces).values({ name: 'neighboring workspace' }).returning();
    const [otherSkill] = await db.insert(skills).values({
      workspaceId: other!.id, name: 'Private', description: 'Other workspace',
      type: 'custom', source: 'manual', body: 'Not shared.',
    }).returning();
    const foreign = await app.inject({
      method: 'POST', url: qualityUrl, payload: { skill_ids: [otherSkill!.id] },
    });
    expect(foreign.statusCode).toBe(422);
    const duplicate = await app.inject({
      method: 'POST', url: qualityUrl, payload: { skill_ids: [errors.id, errors.id] },
    });
    expect(duplicate.statusCode).toBeGreaterThanOrEqual(400);
    expect(duplicate.statusCode).toBeLessThan(500);

    await db.execute(sql`CREATE FUNCTION reject_agent_skill_insert() RETURNS trigger
      LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'forced link failure'; END; $$`);
    await db.execute(sql`CREATE TRIGGER reject_agent_skill_insert
      BEFORE INSERT ON agent_skills FOR EACH ROW EXECUTE FUNCTION reject_agent_skill_insert()`);
    try {
      const failed = await app.inject({
        method: 'POST', url: qualityUrl, payload: { skill_ids: [mocks.id] },
      });
      expect(failed.statusCode).toBe(500);
      expect(toList(await app.inject(qualityUrl))).toEqual(expected);
    } finally {
      await db.execute(sql`DROP TRIGGER reject_agent_skill_insert ON agent_skills`);
      await db.execute(sql`DROP FUNCTION reject_agent_skill_insert()`);
    }

    const rename = await app.inject({
      method: 'PUT', url: `/agents/${quality.id}`, payload: { name: 'Renamed test reviewer', enabled: false },
    });
    expect(rename.statusCode).toBe(200);
    const edit = await app.inject({
      method: 'PATCH', url: `/skills/${errors.id}`,
      payload: { name: 'My branch rules', body: '# My edited instruction', enabled: false },
    });
    expect(edit.statusCode).toBe(200);

    // The legacy installation had no seed key and kept its original v1 snapshot.
    await db.update(agents).set({ seedKey: null }).where(eq(agents.id, quality.id));
    const collision = await app.inject({
      method: 'POST', url: '/agents', payload: {
        name: quality.name, provider: 'openrouter', model: 'model', system_prompt: 'User instructions.',
      },
    });
    expect(collision.statusCode).toBe(201);
    const versionsBefore = await db.select().from(agentVersions).where(eq(agentVersions.agentId, quality.id));
    const skillsBefore = (await app.inject('/skills')).json();
    const snapshotsBefore = await db.select().from(skillVersions).where(eq(skillVersions.skillId, errors.id));

    await Promise.all([seed(db), seed(db)]);

    expect((await app.inject('/skills')).json()).toEqual(skillsBefore);
    expect(await db.select().from(skillVersions).where(eq(skillVersions.skillId, errors.id))).toEqual(snapshotsBefore);
    expect(await db.select().from(agentVersions).where(eq(agentVersions.agentId, quality.id))).toEqual(versionsBefore);
    const after = await db.select().from(agents).where(eq(agents.workspaceId, workspaceId));
    expect(after.filter(({ seedKey }) => seedKey === 'test-quality-reviewer')).toEqual([
      expect.objectContaining({ id: quality.id, name: 'Renamed test reviewer', enabled: false }),
    ]);
    expect(after.find(({ id }) => id === collision.json().id)?.seedKey).toBeNull();
    expect(toList(await app.inject(qualityUrl))).toEqual(expected);

    const removed = await app.inject({ method: 'DELETE', url: `/skills/${errors.id}` });
    expect(removed.statusCode).toBe(200);
    expect(toList(await app.inject(qualityUrl))).toEqual(expected.slice(0, 1));
    expect(toList(await app.inject(generalUrl))).toEqual([]);
  });

  it('summarizes completed runs and decided findings over seven days without multiplying costs', async () => {
    const db = pg.handle.db;
    const created = await app.inject({
      method: 'POST', url: '/agents', payload: {
        name: 'Card metrics fixture', provider: 'openrouter', model: 'model', system_prompt: 'Review tests.',
      },
    });
    expect(created.statusCode).toBe(201);
    const agentId = created.json<{ id: string }>().id;
    const [pull] = await db.select().from(pullRequests).where(eq(pullRequests.workspaceId, workspaceId)).limit(1);
    const recent = { workspaceId, agentId, prId: pull!.id, status: 'done' };
    const [priced] = await db.insert(agentRuns).values([
      { ...recent, costUsd: 0.04 },
      { ...recent, costUsd: 0.08 },
      { ...recent, costUsd: null },
      { ...recent, costUsd: 5, status: 'failed' },
      { ...recent, costUsd: 5, ranAt: new Date(Date.now() - 8 * 86_400_000) },
    ]).returning({ id: agentRuns.id });
    const [review] = await db.insert(reviews).values({
      workspaceId, prId: pull!.id, agentId, runId: priced!.id, kind: 'review',
    }).returning({ id: reviews.id });
    const finding = {
      reviewId: review!.id, file: 'fixture.ts', startLine: 1, endLine: 1, severity: 'WARNING',
      category: 'test', title: 'Fixture', rationale: 'Fixture', confidence: 1,
    };
    await db.insert(findings).values([
      { ...finding, acceptedAt: new Date() },
      { ...finding, dismissedAt: new Date() },
      finding,
    ]);
    const response = await app.inject('/agents');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toContainEqual(expect.objectContaining({
      id: agentId,
      enabled_skill_count: 0,
      stats_7d: { runs: 3, accept_rate: 0.5, avg_cost_usd: 0.06 },
    }));
  });

  it('preserves the existing order with gaps and compacts before an append at the integer limit', async () => {
    const created = await app.inject({ method: 'POST', url: '/agents', payload: {
      name: 'Legacy ordering test', provider: 'openrouter', model: 'model', system_prompt: 'Review tests.',
    } });
    expect(created.statusCode).toBe(201);
    const url = `/agents/${created.json<{ id: string }>().id}/skills`;
    const db = pg.handle.db;
    const inserted = await db.insert(skills).values(['First', 'Last', 'Appended'].map((name) => ({
      workspaceId, name, description: name, type: 'custom' as const, source: 'manual' as const, body: name,
    }))).returning();
    const [first, last, appended] = inserted;
    async function link(skill_id: string, settings = {}) {
      const result = await app.inject({ method: 'POST', url, payload: { skill_id, ...settings } });
      expect(result.statusCode).toBe(200);
      return result.json<{ skill_id: string; order: number; enabled: boolean }[]>();
    }

    await link(first!.id, { order: 0 });
    await link(last!.id, { order: 2 });
    expect((await link(last!.id, { enabled: false }))[1]).toMatchObject({ order: 2, enabled: false });
    expect((await link(appended!.id)).map(({ order }) => order)).toEqual([0, 2, 3]);
    await link(last!.id, { order: 2_147_483_647 });
    expect((await link(appended!.id)).map(({ skill_id, order, enabled }) => [skill_id, order, enabled]))
      .toEqual([[first!.id, 0, true], [last!.id, 1, false], [appended!.id, 2, true]]);
  });

  it('seeds its own presets when another skill has the same name', async () => {
    const { db } = pg.handle;
    const { userId } = await seed(db);
    const [other] = await db.insert(workspaces).values({ name: 'preset collision test' }).returning();
    const [collision] = await db.insert(skills).values({
      workspaceId: other!.id, name: 'Error branch coverage', description: 'A different skill',
      type: 'custom', source: 'manual', body: 'Existing custom instructions.', enabled: false,
    }).returning();
    const options = { workspaceId: other!.id, userId, provider: 'openrouter' as const, model: 'model' };
    await Promise.all([seedTestQualityReviewer(db, options), seedTestQualityReviewer(db, options)]);
    const installed = await db.select().from(agents).where(eq(agents.workspaceId, other!.id));
    expect(installed).toHaveLength(1);
    const catalog = await db.select().from(skills).where(eq(skills.workspaceId, other!.id));
    expect(catalog).toHaveLength(4);
    expect(catalog.find(({ id }) => id === collision!.id)).toMatchObject({
      body: 'Existing custom instructions.', enabled: false,
    });
    const newSkill = catalog.find(({ id, name }) => id !== collision!.id && name === collision!.name);
    expect(newSkill).toMatchObject({ type: 'rubric', enabled: true });
  });

});
