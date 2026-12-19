import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OnboardingTour } from '@devdigest/shared';
import { createDb } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';
import { seed } from '../src/db/seed.js';
import * as t from '../src/db/schema.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';

const suite = (await dockerAvailable()) ? describe : describe.skip;

suite('Seeded onboarding tour', () => {
  let pg: PgFixture;
  let workspaceId: string;
  let repoId: string;

  beforeAll(async () => {
    pg = await startPg();
    ({ workspaceId } = await seed(pg.handle.db));
    const [repo] = await pg.handle.db
      .select()
      .from(t.repos)
      .where(and(eq(t.repos.workspaceId, workspaceId), eq(t.repos.fullName, 'acme/payments-api')));
    repoId = repo!.id;
  });

  afterAll(async () => {
    await pg?.stop();
  });

  const storedRows = () => pg.handle.db.select().from(t.onboarding).where(eq(t.onboarding.repoId, repoId));

  it('gives the demo repository one tour that parses as an OnboardingTour with all five sections filled', async () => {
    const rows = await storedRows();
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    const sections = row.json as Record<string, unknown>;

    const tour = OnboardingTour.parse({
      commit_sha: row.commitSha,
      files_indexed: row.filesIndexed,
      generated_at: row.generatedAt.toISOString(),
      model: row.model,
      tokens_in: row.tokensIn,
      tokens_out: row.tokensOut,
      cost_usd: row.costUsd,
      ...sections,
    });

    expect(tour.commit_sha).toMatch(/^[0-9a-f]{40}$/);
    expect(tour.model).toBe('seed');
    expect(tour.architecture.summary_md.length).toBeGreaterThan(0);
    expect(tour.architecture.diagram).toMatch(/^flowchart LR/);
    expect(tour.critical_paths.length).toBeGreaterThan(0);
    expect(tour.run_steps.length).toBeGreaterThan(0);
    expect(tour.reading_path.length).toBeGreaterThan(0);
    expect(tour.first_tasks.length).toBeGreaterThan(0);
  });

  it('keeps a stored tour when the seed runs again', async () => {
    await pg.handle.db.update(t.onboarding).set({ model: 'real-model' }).where(eq(t.onboarding.repoId, repoId));

    await seed(pg.handle.db);

    const rows = await storedRows();
    expect(rows.map((r) => r.model)).toEqual(['real-model']);
  });

  it('rejects a json column that is not an object', async () => {
    const [other] = await pg.handle.db
      .insert(t.repos)
      .values({ workspaceId, owner: 'acme', name: 'check-probe', fullName: 'acme/check-probe' })
      .returning();

    await expect(
      pg.handle.db.execute(sql`
        insert into onboarding (repo_id, commit_sha, files_indexed, model, tokens_in, tokens_out, json)
        values (${other!.id}, ${'0'.repeat(40)}, 1, 'm', 0, 0, '[]'::jsonb)
      `),
    ).rejects.toMatchObject({ cause: { code: '23514' } });
  });

  it('upgrades a database that holds an old free-form tour row, dropping that row', async () => {
    await pg.handle.db.execute(sql`create database onboarding_upgrade`);
    const url = new URL(pg.url);
    url.pathname = '/onboarding_upgrade';
    const database = createDb(url.href);
    const folder = await mkdtemp(join(tmpdir(), 'onboarding-migrations-'));
    try {
      const source = new URL('../src/db/migrations/', import.meta.url);
      const journal = JSON.parse(await readFile(new URL('meta/_journal.json', source), 'utf8'));
      // The database before 0022: the migrator skips a migration older than the newest applied one.
      journal.entries = journal.entries.filter(({ idx }: { idx: number }) => idx < 22);
      await mkdir(join(folder, 'meta'));
      await writeFile(join(folder, 'meta/_journal.json'), JSON.stringify(journal));
      for (const { tag } of journal.entries) {
        await copyFile(new URL(`${tag}.sql`, source), join(folder, `${tag}.sql`));
      }
      await database.db.execute(sql`create extension vector`);
      await migrate(database.db, { migrationsFolder: folder });

      const [workspace] = await database.db.insert(t.workspaces).values({ name: 'old' }).returning();
      const [repo] = await database.db
        .insert(t.repos)
        .values({ workspaceId: workspace!.id, owner: 'o', name: 'r', fullName: 'o/r' })
        .returning();
      await database.db.execute(
        sql`insert into onboarding (repo_id, json) values (${repo!.id}, '{"sections": []}'::jsonb)`,
      );

      const failure = await runMigrations(url.href).then(
        () => undefined,
        (error: Error) => error,
      );

      expect(failure?.cause ?? failure).toBeUndefined();
      const left = await database.db.execute(sql`select repo_id from onboarding`);
      expect(left).toHaveLength(0);
      const columns = await database.db.execute<{ column_name: string }>(
        sql`select column_name from information_schema.columns where table_name = 'onboarding'`,
      );
      expect(columns.map((c) => c.column_name).sort()).toEqual(
        ['commit_sha', 'cost_usd', 'files_indexed', 'generated_at', 'json', 'model', 'repo_id', 'tokens_in', 'tokens_out'],
      );
    } finally {
      await database.close();
      await rm(folder, { recursive: true, force: true });
    }
  });
});
