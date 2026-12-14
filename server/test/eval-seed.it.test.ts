import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { and, asc, eq, sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EvalCaseListItem } from '@devdigest/shared';
import { buildApp } from '../src/app.js';
import { createDb } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';
import { parseUnifiedDiff } from '../src/adapters/git/diff-parser.js';
import { MockGitClient, MockGitHubClient, MockSecretsProvider } from '../src/adapters/mocks.js';
import * as t from '../src/db/schema.js';
import { seed } from '../src/db/seed.js';
import { SECURITY_EVAL_CASES, seedSecurityEvalCases } from '../src/db/seed-evals.js';
import { checkCase } from '../src/modules/eval/domain/case-rules.js';
import { loadConfig } from '../src/platform/config.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';

/**
 * T8 (SPEC-2026-12-13-eval-pipeline AC-68, AC-69): the default seed stores the
 * Security Reviewer eval case set, which the case routes serve, and a second
 * seed adds no copy. No model, GitHub or Git call is made.
 */

const suite = (await dockerAvailable()) ? describe : describe.skip;

suite('seeded Security Reviewer eval cases', () => {
  let pg: PgFixture;
  let app: FastifyInstance;
  let workspaceId: string;
  let agentId: string;

  const db = () => pg.handle.db;

  /** The Security Reviewer's cases as `GET /agents/:id/eval-cases` serves them. */
  const listCases = async () => {
    const res = await app.inject({ method: 'GET', url: `/agents/${agentId}/eval-cases` });
    expect(res.statusCode, res.body).toBe(200);
    return EvalCaseListItem.array().parse(res.json());
  };

  beforeAll(async () => {
    pg = await startPg();
    ({ workspaceId } = await seed(db()));
    const [agent] = await db()
      .select({ id: t.agents.id })
      .from(t.agents)
      .where(and(eq(t.agents.workspaceId, workspaceId), eq(t.agents.name, 'Security Reviewer')))
      .orderBy(asc(t.agents.createdAt));
    agentId = agent!.id;
    app = await buildApp({
      config: loadConfig({ ...process.env, NODE_ENV: 'test' } as NodeJS.ProcessEnv),
      db: db(),
      overrides: { git: new MockGitClient(), github: new MockGitHubClient(), secrets: new MockSecretsProvider() },
    });
  });

  afterAll(async () => {
    await app?.close();
    await pg?.stop();
  });

  it('creates at least 8 cases of the three kinds, each expectation touching a hunk (AC-68)', async () => {
    const cases = await listCases();

    // The default seed creates at least 8 eval cases for the seeded Security Reviewer.
    expect(cases.length).toBeGreaterThanOrEqual(8);
    // They include a must_find case, a must_not_flag case and an "Expect no findings" case.
    expect({
      mustFind: cases.some((item) => item.expectations.some((e) => e.kind === 'must_find')),
      mustNotFlag: cases.some((item) => item.expectations.some((e) => e.kind === 'must_not_flag')),
      expectNoFindings: cases.some((item) => item.expect_no_findings),
    }).toEqual({ mustFind: true, mustNotFlag: true, expectNoFindings: true });
    // Every stored expectation touches a hunk of its stored case diff.
    expect(cases.flatMap((item) => checkCase(item, parseUnifiedDiff(item.input_diff)))).toEqual([]);
  });

  it('creates no second copy of any seeded case when the seed runs again (AC-69)', async () => {
    const before = await listCases();

    await seed(db());

    const after = await listCases();
    // The second seed leaves exactly the same cases, under the same ids.
    expect(after.map((item) => item.id).sort()).toEqual(before.map((item) => item.id).sort());
  });

  it('keeps a user edit of a seeded case when the seed runs again (AC-69)', async () => {
    // The first seeded case; the next test uses the last one, so the two do not touch the same case.
    const seeded = (await listCases()).find((item) => item.name === SECURITY_EVAL_CASES[0]!.name);
    const { id, agent_id: _agent, source: _source, created_at: _created, updated_at: _updated, latest_result: _latest, ...content } = seeded!;
    const edited = { ...content, name: 'My renamed seeded case', notes: 'Edited by the user.' };
    const put = await app.inject({ method: 'PUT', url: `/eval-cases/${id}`, payload: edited });
    expect(put.statusCode, put.body).toBe(200);

    await seed(db());

    const cases = await listCases();
    // The seed finds the case by its seed key, not its name, so it neither overwrites the edit nor adds a copy.
    expect(cases.filter((item) => item.id === id)).toEqual([expect.objectContaining({ name: edited.name, notes: edited.notes })]);
    expect(cases.some((item) => item.name === seeded!.name)).toBe(false);
  });

  it('does not bring back a deleted seeded case when the seed runs again (AC-19)', async () => {
    // The second seeded case; the tests before and after use the first and the last.
    const deleted = SECURITY_EVAL_CASES[1]!;
    const stored = (await listCases()).find((item) => item.name === deleted.name)!;
    const countBefore = (await listCases()).length;
    const removed = await app.inject({ method: 'DELETE', url: `/eval-cases/${stored.id}` });
    expect(removed.statusCode, removed.body).toBe(200);

    // `./scripts/dev.sh` runs the seed on every start.
    await seed(db());

    const cases = await listCases();
    const seedKeys = await db()
      .select({ seedKey: t.evalCases.seedKey })
      .from(t.evalCases)
      .where(eq(t.evalCases.agentId, agentId));
    // The deleted case stays deleted: one case fewer, and its seed key is not stored again.
    expect(cases).toHaveLength(countBefore - 1);
    expect(seedKeys.map((row) => row.seedKey)).not.toContain(deleted.seed_key);
  });

  /** A workspace with its own Security Reviewer that has no eval case, as on the first seed after the eval tables were created. */
  const otherSecurityReviewer = async () => {
    const [ws] = await db().insert(t.workspaces).values({ name: `eval-seed-${Math.random()}` }).returning();
    const [agent] = await db()
      .insert(t.agents)
      .values({ workspaceId: ws!.id, name: 'Security Reviewer', provider: 'openrouter', model: 'm', systemPrompt: 'p' })
      .returning();
    return { workspaceId: ws!.id, agentId: agent!.id };
  };
  const seedKeysOf = async (id: string) =>
    (await db().select({ seedKey: t.evalCases.seedKey }).from(t.evalCases).where(eq(t.evalCases.agentId, id))).map((row) => row.seedKey);

  it('seeds the set for an existing Security Reviewer that has no eval case and no eval run', async () => {
    const other = await otherSecurityReviewer();

    await seedSecurityEvalCases(db(), other.workspaceId);

    // The agent gets every seeded case.
    expect((await seedKeysOf(other.agentId)).sort()).toEqual(SECURITY_EVAL_CASES.map((item) => item.seed_key).sort());
  });

  it('seeds nothing for a Security Reviewer whose cases were all deleted after a run', async () => {
    const other = await otherSecurityReviewer();
    await db()
      .insert(t.evalRuns)
      .values({
        workspaceId: other.workspaceId,
        agentId: other.agentId,
        status: 'succeeded',
        datasetNumber: 1,
        datasetFingerprint: 'f',
        caseCount: 1,
        scoringRuleVersion: 'file-line-overlap/1',
        config: { agent_version: 1, provider: 'openrouter', model: 'm', system_prompt: 'p', strategy: 'single-pass', skills: [] },
        cases: [],
      });

    await seedSecurityEvalCases(db(), other.workspaceId);

    // A run shows the user already had a case set, so the deleted cases stay deleted.
    expect(await seedKeysOf(other.agentId)).toEqual([]);
  });

  it('keeps a user case that holds a seeded case name when the seed runs again', async () => {
    const victim = SECURITY_EVAL_CASES[SECURITY_EVAL_CASES.length - 1]!;
    const stored = (await listCases()).find((item) => item.name === victim.name)!;
    const removed = await app.inject({ method: 'DELETE', url: `/eval-cases/${stored.id}` });
    expect(removed.statusCode, removed.body).toBe(200);
    const { seed_key: _key, ...content } = victim;
    const created = await app.inject({
      method: 'POST',
      url: `/agents/${agentId}/eval-cases`,
      payload: { ...content, notes: 'Written by the user.' },
    });
    expect(created.statusCode, created.body).toBe(201);
    const countBefore = (await listCases()).length;

    // A name the user already took does not make the whole seed fail.
    await expect(seed(db())).resolves.toEqual({ workspaceId, userId: expect.any(String) });

    const cases = await listCases();
    // The user's case stays as written, and the seed adds no second case of that name.
    expect(cases.filter((item) => item.name === victim.name)).toEqual([
      expect.objectContaining({ id: created.json().id, notes: 'Written by the user.' }),
    ]);
    expect(cases).toHaveLength(countBefore);
  });

  it('does not bring the set back after the user deleted every case, with no eval run (AC-19)', async () => {
    for (const item of await listCases()) {
      const removed = await app.inject({ method: 'DELETE', url: `/eval-cases/${item.id}` });
      expect(removed.statusCode, removed.body).toBe(200);
    }

    // `./scripts/dev.sh` runs the seed on every start.
    await seed(db());

    // The case set was applied once, so the deleted cases stay deleted.
    expect(await listCases()).toEqual([]);
  });

  /**
   * A scratch database at migration 0023, the state before the eval case marker table. `upgrade` applies the real
   * later migrations to it, as `runMigrations` does on start.
   */
  const withDatabaseAt0023 = async (
    name: string,
    run: (database: ReturnType<typeof createDb>, upgrade: () => Promise<void>) => Promise<void>,
  ) => {
    await db().execute(sql.raw(`create database ${name}`));
    const url = new URL(pg.url);
    url.pathname = `/${name}`;
    const database = createDb(url.href);
    const folder = await mkdtemp(join(tmpdir(), 'eval-seed-migrations-'));
    try {
      const source = new URL('../src/db/migrations/', import.meta.url);
      const journal = JSON.parse(await readFile(new URL('meta/_journal.json', source), 'utf8'));
      // The database at 0023: the migrator skips a migration older than the newest applied one.
      journal.entries = journal.entries.filter(({ idx }: { idx: number }) => idx <= 23);
      await mkdir(join(folder, 'meta'));
      await writeFile(join(folder, 'meta/_journal.json'), JSON.stringify(journal));
      for (const { tag } of journal.entries) {
        await copyFile(new URL(`${tag}.sql`, source), join(folder, `${tag}.sql`));
      }
      await database.db.execute(sql`create extension vector`);
      await migrate(database.db, { migrationsFolder: folder });

      await run(database, async () => {
        const failure = await runMigrations(url.href).then(
          () => undefined,
          (error: Error) => error,
        );
        // The upgrade applies.
        expect(failure?.cause ?? failure).toBeUndefined();
      });
    } finally {
      await database.close();
      await rm(folder, { recursive: true, force: true });
    }
  };

  it('does not reseed an agent that had seeded cases before the database was upgraded (AC-19)', async () => {
    await withDatabaseAt0023('eval_seed_upgrade', async (database, upgrade) => {
      const [ws] = await database.db.insert(t.workspaces).values({ name: 'old' }).returning();
      const [agent] = await database.db
        .insert(t.agents)
        .values({ workspaceId: ws!.id, name: 'Security Reviewer', provider: 'openrouter', model: 'm', systemPrompt: 'p' })
        .returning();
      // The old seed left one seeded case; the user deleted the others.
      const kept = SECURITY_EVAL_CASES[0]!;
      await database.db.execute(sql`
        insert into eval_cases (workspace_id, agent_id, seed_key, name, input_diff, pr_title, pr_description, expectations)
        values (${ws!.id}, ${agent!.id}, ${kept.seed_key}, ${kept.name}, ${kept.input_diff}, ${kept.pr_title}, ${kept.pr_description}, '[]'::jsonb)
      `);

      await upgrade();
      await database.db.delete(t.evalCases).where(eq(t.evalCases.agentId, agent!.id));

      await seedSecurityEvalCases(database.db, ws!.id);

      // The agent had the set before the upgrade, so its deleted cases stay deleted.
      const left = await database.db.select({ id: t.evalCases.id }).from(t.evalCases).where(eq(t.evalCases.agentId, agent!.id));
      expect(left).toEqual([]);
    });
  });

  it('does not reseed an agent that had an eval run but no seeded case before the database was upgraded (AC-19)', async () => {
    await withDatabaseAt0023('eval_seed_upgrade_run', async (database, upgrade) => {
      const [ws] = await database.db.insert(t.workspaces).values({ name: 'old' }).returning();
      const [agent] = await database.db
        .insert(t.agents)
        .values({ workspaceId: ws!.id, name: 'Security Reviewer', provider: 'openrouter', model: 'm', systemPrompt: 'p' })
        .returning();
      // The agent ran an eval before the upgrade, so the user had a case set; none of its cases is left.
      await database.db.insert(t.evalRuns).values({
        workspaceId: ws!.id,
        agentId: agent!.id,
        status: 'succeeded',
        datasetNumber: 1,
        datasetFingerprint: 'f',
        caseCount: 1,
        scoringRuleVersion: 'file-line-overlap/1',
        config: { agent_version: 1, provider: 'openrouter', model: 'm', system_prompt: 'p', strategy: 'single-pass', skills: [] },
        cases: [],
      });

      await upgrade();

      // The upgrade itself recorded the agent as seeded. The seed would also record it, so read the marker before the seed runs.
      const markedByUpgrade = await database.db.select({ agentId: t.evalCaseSeeds.agentId }).from(t.evalCaseSeeds);
      expect(markedByUpgrade).toEqual([{ agentId: agent!.id }]);

      await seedSecurityEvalCases(database.db, ws!.id);

      // The agent ran an eval before the upgrade, so the seed adds no case.
      const left = await database.db.select({ id: t.evalCases.id }).from(t.evalCases).where(eq(t.evalCases.agentId, agent!.id));
      expect(left).toEqual([]);
    });
  });
});
