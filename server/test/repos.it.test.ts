import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { Repo } from '@devdigest/shared';
import { and, eq, sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { MockGitClient, MockGitHubClient } from '../src/adapters/mocks.js';
import { createDb } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';
import { DEFAULT_WORKSPACE_NAME, seed } from '../src/db/seed.js';
import * as t from '../src/db/schema.js';
import { RepoRepository } from '../src/modules/repos/repository.js';
import { loadConfig } from '../src/platform/config.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';

const suite = (await dockerAvailable()) ? describe : describe.skip;

suite('Adding repositories', () => {
  let pg: PgFixture;
  let app: FastifyInstance;
  let workspaceId: string;

  beforeAll(async () => {
    pg = await startPg();
    const { db } = pg.handle;
    await seed(db);
    const [workspace] = await db.select().from(t.workspaces).where(eq(t.workspaces.name, DEFAULT_WORKSPACE_NAME));
    workspaceId = workspace!.id;
    app = await buildApp({
      config: loadConfig({ ...process.env, NODE_ENV: 'test' }),
      db,
      overrides: { git: new MockGitClient(), github: new MockGitHubClient() },
    });
  });

  afterAll(async () => {
    await app?.container.jobs.onIdle();
    await app?.close();
    await pg?.stop();
  });

  const add = (url: string) => app.inject({ method: 'POST', url: '/repos', payload: { url } });

  const stored = (fullName: string) =>
    pg.handle.db
      .select()
      .from(t.repos)
      .where(and(eq(t.repos.workspaceId, workspaceId), sql`lower(${t.repos.fullName}) = ${fullName}`));

  it.each([
    'https://github.com/acme/app',
    'https://github.com/ACME/APP.git',
    'https://github.com/aCmE/App/',
  ])('returns the existing repository for %s', async (url) => {
    const first = await add('https://github.com/Acme/App');
    expect(first.statusCode === 201 || first.statusCode === 200, first.body).toBe(true);

    const again = await add(url);

    expect(again.statusCode, again.body).toBe(200);
    expect(again.json<Repo>()).toMatchObject({ id: first.json<Repo>().id, full_name: 'Acme/App' });
    expect(await stored('acme/app')).toHaveLength(1);
  });

  it('keeps names that only look alike apart', async () => {
    expect((await add('https://github.com/acme/web_app')).statusCode).toBe(201);
    expect((await add('https://github.com/acme/web-app')).statusCode).toBe(201);
  });

  it('rejects a second row that differs only in case within one workspace', async () => {
    const { db } = pg.handle;
    const insert = (workspace: string, owner: string, name: string) =>
      db.insert(t.repos).values({ workspaceId: workspace, owner, name, fullName: `${owner}/${name}` });
    await insert(workspaceId, 'Direct', 'Case');
    await expect(insert(workspaceId, 'Direct', 'Case')).rejects.toMatchObject({ cause: { code: '23505' } });

    await expect(insert(workspaceId, 'direct', 'CASE')).rejects.toMatchObject({ cause: { code: '23505' } });

    const [other] = await db.insert(t.workspaces).values({ name: 'other' }).returning();
    await insert(other!.id, 'direct', 'case');
  });

  it('stores and clones once when two adds in different case race past the lookup', async () => {
    const find = RepoRepository.prototype.findByFullName;
    const firstLookups: unknown[] = [];
    let calls = 0;
    let release!: () => void;
    const bothLookedUp = new Promise<void>((resolve) => (release = resolve));
    // Hold the first two lookups until both have answered; later lookups pass through.
    const spy = vi
      .spyOn(RepoRepository.prototype, 'findByFullName')
      .mockImplementation(async function (this: RepoRepository, ...args) {
        const call = ++calls;
        const row = await find.apply(this, args);
        if (call <= 2) {
          firstLookups.push(row);
          if (firstLookups.length === 2) release();
          await bothLookedUp;
        }
        return row;
      });

    try {
      const responses = await Promise.all([
        add('https://github.com/Race/Repo'),
        add('https://github.com/race/REPO'),
      ]);
      const rows = await stored('race/repo');
      const cloneJobs = await pg.handle.db
        .select()
        .from(t.jobs)
        .where(and(eq(t.jobs.kind, 'clone'), sql`lower(${t.jobs.payload}->>'owner') = 'race'`));

      expect(firstLookups).toEqual([undefined, undefined]);
      expect(
        {
          statuses: responses.map((r) => r.statusCode).sort(),
          ids: [...new Set(responses.map((r) => r.json<Repo>().id))],
          storedRows: rows.length,
          cloneJobs: cloneJobs.length,
        },
        responses.map((r) => r.body).join('\n'),
      ).toEqual({ statuses: [200, 201], ids: [rows[0]!.id], storedRows: 1, cloneJobs: 1 });
    } finally {
      spy.mockRestore();
    }
  });

  it('refuses to upgrade over rows that differ only in case, changing nothing until they are removed', async () => {
    await pg.handle.db.execute(sql`create database repos_upgrade`);
    const url = new URL(pg.url);
    url.pathname = '/repos_upgrade';
    const database = createDb(url.href);
    const folder = await mkdtemp(join(tmpdir(), 'repos-migrations-'));
    try {
      const source = new URL('../src/db/migrations/', import.meta.url);
      const journal = JSON.parse(await readFile(new URL('meta/_journal.json', source), 'utf8'));
      journal.entries = journal.entries.filter(({ idx }: { idx: number }) => idx <= 19);
      await mkdir(join(folder, 'meta'));
      await writeFile(join(folder, 'meta/_journal.json'), JSON.stringify(journal));
      for (const { tag } of journal.entries) {
        await copyFile(new URL(`${tag}.sql`, source), join(folder, `${tag}.sql`));
      }
      await database.db.execute(sql`create extension vector`);
      await migrate(database.db, { migrationsFolder: folder });

      const [one, two] = await database.db
        .insert(t.workspaces)
        .values([{ name: 'one' }, { name: 'two' }])
        .returning();
      const row = (workspace: string, fullName: string) => {
        const [owner, name] = fullName.split('/') as [string, string];
        return { workspaceId: workspace, owner, name, fullName };
      };
      // Two duplicate groups, plus one name shared across workspaces, which is allowed.
      const before = await database.db
        .insert(t.repos)
        .values([
          row(one!.id, 'Acme/Dup'),
          row(one!.id, 'acme/dup'),
          row(two!.id, 'Team/Tool'),
          row(two!.id, 'team/TOOL'),
          row(one!.id, 'Solo/App'),
          row(two!.id, 'solo/app'),
        ])
        .returning();
      const indexes = async () => {
        const found = await database.db.execute<{ indexname: string }>(
          sql`select indexname from pg_indexes where tablename = 'repos'`,
        );
        return found.map((index) => index.indexname);
      };

      const refusal = await runMigrations(url.href).then(
        () => undefined,
        (error: Error) => error,
      );

      expect(refusal, 'runMigrations must reject while duplicates exist').toBeDefined();
      const { message } = refusal!.cause as Error;
      for (const listed of [one!.id, 'Acme/Dup', 'acme/dup', two!.id, 'Team/Tool', 'team/TOOL']) {
        expect(message).toContain(listed);
      }
      expect(message).not.toMatch(/solo\/app/i);
      expect(message).toMatch(/nothing was changed/i);
      expect(message).toMatch(/remove/i);
      const after = await database.db.select().from(t.repos);
      expect(after).toHaveLength(before.length);
      expect(after).toEqual(expect.arrayContaining(before));
      expect(await indexes()).toContain('repos_ws_fullname_uq');
      expect(await indexes()).not.toContain('repos_ws_fullname_lower_uq');

      for (const extra of [before[1]!, before[3]!]) {
        await database.db.delete(t.repos).where(eq(t.repos.id, extra.id));
      }
      await runMigrations(url.href);

      expect(await indexes()).toContain('repos_ws_fullname_lower_uq');
      expect(await indexes()).not.toContain('repos_ws_fullname_uq');
      await expect(database.db.insert(t.repos).values(row(one!.id, 'ACME/DUP')))
        .rejects.toMatchObject({ cause: { code: '23505' } });
    } finally {
      await database.close();
      await rm(folder, { recursive: true, force: true });
    }
  });

  it('seeds without a second demo repo after a user re-added it in different case', async () => {
    const { db } = pg.handle;
    await db
      .delete(t.repos)
      .where(and(eq(t.repos.workspaceId, workspaceId), eq(t.repos.fullName, 'acme/payments-api')));
    const added = await add('https://github.com/Acme/Payments-API');
    expect(added.statusCode, added.body).toBe(201);

    await seed(db);

    expect((await stored('acme/payments-api')).map((repo) => repo.fullName)).toEqual(['Acme/Payments-API']);
  });
});
