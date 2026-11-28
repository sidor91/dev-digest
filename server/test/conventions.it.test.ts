import { execFileSync } from 'node:child_process';
import { copyFile, mkdtemp, mkdir, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { eq, sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ConventionCandidate, Skill } from '@devdigest/shared';
import { buildApp } from '../src/app.js';
import { SimpleGitClient } from '../src/adapters/git/simple-git.js';
import { MockLLMProvider } from '../src/adapters/mocks.js';
import { createDb } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';
import { DEFAULT_WORKSPACE_NAME, seed } from '../src/db/seed.js';
import * as t from '../src/db/schema.js';
import { RepoIntelService } from '../src/modules/repo-intel/service.js';
import { loadConfig } from '../src/platform/config.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';

const suite = (await dockerAvailable()) ? describe : describe.skip;
const ref = { owner: 'fixture', name: 'shipping' };
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const first = { rule: 'Use integer cents', evidence_path: 'src/quote.ts', evidence_snippet: 'const cents = 500;', confidence: 0.9 };
const second = { rule: 'Use strict TypeScript', evidence_path: 'src/tsconfig.json', evidence_snippet: '"strict": true', confidence: 0.95 };
const third = { ...first, rule: 'Name the variable cents' };
const prettier = { rule: 'Use single quotes', evidence_path: 'package.json', evidence_snippet: '"singleQuote": true', confidence: 0.99 };
const fixtures = { ConventionExtraction: { candidates: [
  first, second, third, prettier,
  { ...first, rule: 'Fabricated quote', evidence_snippet: 'const cents = 999;' },
  { ...first, rule: 'Unselected file', evidence_path: 'unselected.ts' },
  { ...first, rule: 'Symlinked file', evidence_path: 'src/symlink.ts' },
  { ...first, rule: 'Uncommitted source', evidence_snippet: '// local edit' },
  { ...first, rule: 'Lossy quote', evidence_path: 'src/legacy.ts', evidence_snippet: '// caf�' },
  { ...first, rule: 'Untracked config', evidence_path: 'src/.prettierrc', evidence_snippet: '"semi": false' },
] } };

suite('Repository conventions', () => {
  let pg: PgFixture;
  let app: FastifyInstance;
  let cloneDir: string;
  let clone: string;
  let sha: string;
  let path: string;
  let otherPath: string;
  const llm = new MockLLMProvider('anthropic', { structuredBySchema: fixtures });
  const sample = vi.spyOn(RepoIntelService.prototype, 'getConventionSamples')
    .mockResolvedValue(['src/quote.ts', 'src/symlink.ts', 'src/legacy.ts']);

  beforeAll(async () => {
    pg = await startPg();
    cloneDir = await mkdtemp(join(tmpdir(), 'conventions-test-'));
    const gitClient = new SimpleGitClient(cloneDir);
    clone = gitClient.clonePathFor(ref);
    await mkdir(join(clone, 'src'), { recursive: true });
    git(clone, 'init', '-q');
    git(clone, 'config', 'user.email', 'test@example.com');
    git(clone, 'config', 'user.name', 'Conventions test');
    await writeFile(join(clone, 'src/quote.ts'), '// quote\nconst cents = 500;\n');
    await writeFile(join(clone, 'src/legacy.ts'), Buffer.from('// café\n', 'latin1'));
    await writeFile(join(clone, 'unselected.ts'), 'const cents = 500;\n');
    await symlink('../unselected.ts', join(clone, 'src/symlink.ts'));
    await writeFile(join(clone, 'src/tsconfig.json'), '{"compilerOptions":{"strict": true}}\n');
    await writeFile(join(clone, 'package.json'), '{\n  "name": "fixture",\n  "prettier": {\n    "singleQuote": true\n  }\n}\n');
    git(clone, 'add', '.');
    git(clone, 'commit', '-q', '-m', 'Fixture');
    sha = git(clone, 'rev-parse', 'HEAD');
    await writeFile(join(clone, 'src/quote.ts'), '// local edit\n// quote\nconst cents = 500;\n');
    await writeFile(join(clone, 'package.json'), '{"name":"fixture"}\n');
    await writeFile(join(clone, 'src/.prettierrc'), '{"semi": false}\n');
    await unlink(join(clone, 'src/symlink.ts'));
    await writeFile(join(clone, 'src/symlink.ts'), 'const cents = 500;\n');
    const { db } = pg.handle;
    await seed(db);
    const [workspace] = await db.select().from(t.workspaces).where(eq(t.workspaces.name, DEFAULT_WORKSPACE_NAME));
    const workspaceId = workspace!.id;
    const [repo, other] = await db.insert(t.repos).values([
      { workspaceId, owner: 'fixture', name: 'shipping', fullName: 'fixture/shipping', clonePath: clone },
      { workspaceId, owner: 'fixture', name: 'other', fullName: 'fixture/other' },
    ]).returning();
    path = `/repos/${repo!.id}/conventions`;
    otherPath = `/repos/${other!.id}/conventions`;
    app = await buildApp({
      config: loadConfig({ ...process.env, NODE_ENV: 'test' }), db,
      overrides: { git: gitClient, llm: { anthropic: llm } },
    });
    const settings = await app.inject({
      method: 'PUT', url: '/settings',
      payload: { feature_models: { conventions: { provider: 'anthropic', model: 'fixture-model' } } },
    });
    expect(settings.statusCode, settings.body).toBe(200);
  });

  afterAll(async () => {
    sample.mockRestore();
    await app?.close();
    await pg?.stop();
    if (cloneDir) await rm(cloneDir, { recursive: true, force: true });
  });

  it('grounds exact evidence with one structured call and keeps decisions, edits, and IDs on rescan', async () => {
    expect((await app.inject(path)).json()).toEqual([]);
    const scan = await app.inject({ method: 'POST', url: `${path}/scan` });
    expect(scan.statusCode, scan.body).toBe(200);
    expect(sample).toHaveBeenCalledTimes(1);
    expect(sample).toHaveBeenCalledWith(path.split('/')[2], 12);
    expect(llm.calls).toEqual([{
      method: 'completeStructured',
      req: expect.objectContaining({ model: 'fixture-model', maxRetries: 0 }),
    }]);
    const candidates = scan.json<ConventionCandidate[]>();
    expect(candidates.map(({ rule }) => rule).sort()).toEqual([first.rule, second.rule, third.rule, prettier.rule].sort());
    const byRule = (rule: string) => candidates.find((candidate) => candidate.rule === rule)!;
    expect(byRule(first.rule)).toMatchObject({
      status: 'pending', evidence_sha: sha, evidence_start_line: 2, evidence_end_line: 2,
    });
    expect(byRule(prettier.rule)).toMatchObject({
      evidence_path: 'package.json', evidence_snippet: prettier.evidence_snippet,
      evidence_sha: sha, evidence_start_line: 4, evidence_end_line: 4,
    });
    const id = byRule(first.rule).id;
    for (const [rule, payload] of [
      [first.rule, { status: 'accepted', rule: 'Represent every quote in integer cents' }],
      [second.rule, { status: 'accepted' }],
      [third.rule, { status: 'rejected' }],
    ] as const) {
      const updated = await app.inject({ method: 'PATCH', url: `${path}/${byRule(rule).id}`, payload });
      expect(updated.statusCode, updated.body).toBe(200);
    }
    expect((await app.inject(path)).json()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id, status: 'accepted', rule: 'Represent every quote in integer cents' }),
      expect.objectContaining({ id: byRule(third.rule).id, status: 'rejected' }),
    ]));
    await writeFile(join(clone, 'src/quote.ts'), '// quote\n// local convention\nconst cents = 500;\n');
    git(clone, 'add', 'src/quote.ts');
    git(clone, 'commit', '-q', '-m', 'Move the quote');
    const newSha = git(clone, 'rev-parse', 'HEAD');
    fixtures.ConventionExtraction.candidates.push({ ...second, rule: 'Keep strict mode explicit' });
    const rescan = await app.inject({ method: 'POST', url: `${path}/scan` });
    expect(rescan.statusCode, rescan.body).toBe(200);
    const rescanned = rescan.json<ConventionCandidate[]>();
    expect(rescanned).toHaveLength(5);
    expect(rescanned).toEqual(expect.arrayContaining([
      expect.objectContaining({ id, status: 'accepted', rule: 'Represent every quote in integer cents', evidence_sha: newSha, evidence_start_line: 3 }),
      expect.objectContaining({ id: byRule(second.rule).id, status: 'accepted' }),
      expect.objectContaining({ id: byRule(third.rule).id, status: 'rejected' }),
      expect.objectContaining({ rule: 'Keep strict mode explicit', status: 'pending' }),
    ]));

    const payload = { candidate_ids: [id, byRule(second.rule).id], name: 'repo-conventions', description: 'Shipping rules', body: '# Edited Markdown\n\n- Use integer cents.\n- Use strict TypeScript.\n' };
    const create = (url: string, body: typeof payload) => app.inject({ method: 'POST', url: `${url}/skills`, payload: body });
    expect((await create(otherPath, payload)).statusCode).toBe(409);
    expect((await create(path, { ...payload, candidate_ids: [byRule(third.rule).id] })).statusCode).toBe(409);
    const created = await create(path, payload);
    expect(created.statusCode, created.body).toBe(201);
    const skill = created.json<Skill>();
    expect(skill).toMatchObject({ type: 'convention', source: 'extracted', version: 1, body: payload.body });
    expect(skill.evidence_files?.sort()).toEqual(['src/quote.ts', 'src/tsconfig.json']);
    expect((await app.inject(`/skills/${skill.id}/versions`)).json()).toEqual([
      { version: 1, body: payload.body, created_at: expect.any(String) },
    ]);
    const another = await create(path, {
      ...payload, name: 'strict-typescript', candidate_ids: [byRule(second.rule).id], body: '- Use strict TypeScript.',
    });
    expect(another.statusCode, another.body).toBe(201);
    expect(another.json()).toMatchObject({ evidence_files: ['src/tsconfig.json'], body: '- Use strict TypeScript.' });
    expect((await app.inject({ method: 'POST', url: `${otherPath}/scan` })).statusCode).toBe(409);
    expect(llm.calls).toHaveLength(2);
  });
  it('keeps newer evidence when scans finish in reverse order', async () => {
    const candidate = { ...first, rule: 'Use a fixed conversion factor', evidence_snippet: 'const factor = 10;' };
    const oldModel = new MockLLMProvider('anthropic', { structured: { candidates: [candidate] } });
    const newModel = new MockLLMProvider('anthropic', { structured: { candidates: [
      { ...candidate, evidence_snippet: 'const factor = 100;', confidence: 0.95 },
    ] } });
    const generate = vi.spyOn(llm, 'completeStructured');
    const scan = async () => app.inject({ method: 'POST', url: `${path}/scan` });
    const commit = async (source: string) => {
      await writeFile(join(clone, 'src/quote.ts'), source);
      git(clone, 'add', 'src/quote.ts');
      git(clone, 'commit', '-q', '-m', 'Update conversion');
      return git(clone, 'rev-parse', 'HEAD');
    };
    try {
      await commit('const factor = 10;\n');
      generate.mockImplementationOnce((request) => oldModel.completeStructured(request));
      const initial = await scan();
      expect(initial.statusCode, initial.body).toBe(200);
      const { id } = initial.json<ConventionCandidate[]>().find(({ rule }) => rule === candidate.rule)!;

      let notifyStarted!: () => void;
      let resumeOlder!: () => void;
      const olderStarted = new Promise<void>((resolve) => { notifyStarted = resolve; });
      const olderPaused = new Promise<void>((resolve) => { resumeOlder = resolve; });
      generate.mockImplementationOnce(async (request) => {
        notifyStarted();
        await olderPaused;
        return oldModel.completeStructured(request);
      });
      const older = scan();
      try {
        await Promise.race([olderStarted, older.then(({ body }) => { throw new Error(body); })]);
        const updated = await app.inject({
          method: 'PATCH', url: `${path}/${id}`, payload: { status: 'accepted', rule: 'Keep the fixed factor' },
        });
        expect(updated.statusCode, updated.body).toBe(200);
        const newerSha = await commit('// conversion\nconst factor = 100;\n');
        generate.mockImplementationOnce((request) => newModel.completeStructured(request));
        const newer = await scan();
        expect(newer.statusCode, newer.body).toBe(200);
        const fresh = {
          id, status: 'accepted', rule: 'Keep the fixed factor', confidence: 0.95,
          evidence_sha: newerSha, evidence_start_line: 2, evidence_end_line: 2, evidence_snippet: 'const factor = 100;',
        };
        expect(newer.json()).toContainEqual(expect.objectContaining(fresh));
        resumeOlder();
        const finished = await older;
        expect(finished.statusCode, finished.body).toBe(200);
        expect(finished.json()).toContainEqual(expect.objectContaining(fresh));
        expect((await app.inject(path)).json()).toContainEqual(expect.objectContaining(fresh));
      } finally {
        resumeOlder();
        await older;
      }
    } finally {
      generate.mockRestore();
    }
  });

  it('preserves legacy decisions and evidence text while clearing unverified commit coordinates', async () => {
    await pg.handle.db.execute(sql`create database convention_upgrade`);
    const url = new URL(pg.url);
    url.pathname = '/convention_upgrade';
    const database = createDb(url.href);
    const folder = await mkdtemp(join(tmpdir(), 'conventions-migrations-'));
    try {
      const source = new URL('../src/db/migrations/', import.meta.url);
      const journal = JSON.parse(await readFile(new URL('meta/_journal.json', source), 'utf8'));
      const previousEntries = journal.entries.filter(({ idx }: { idx: number }) => idx <= 14);
      journal.entries = previousEntries.slice(0, -1);
      await mkdir(join(folder, 'meta'));
      await writeFile(join(folder, 'meta/_journal.json'), JSON.stringify(journal));
      for (const { tag } of journal.entries) {
        await copyFile(new URL(`${tag}.sql`, source), join(folder, `${tag}.sql`));
      }
      await database.db.execute(sql`create extension vector`);
      await migrate(database.db, { migrationsFolder: folder });
      const [ws] = await database.db.insert(t.workspaces).values({ name: 'upgrade' }).returning();
      const [repo] = await database.db.insert(t.repos).values({
        workspaceId: ws!.id, owner: 'fixture', name: 'upgrade', fullName: 'fixture/upgrade',
      }).returning();
      const rows = await database.db.execute<{ id: string; accepted: boolean }>(sql`
        insert into conventions (workspace_id, repo_id, rule, evidence_path, evidence_snippet, confidence, accepted)
        values
          (${ws!.id}, ${repo!.id}, 'Use cents', 'old.ts', 'const cents = 42;', 0.93, true),
          (${ws!.id}, ${repo!.id}, 'Use cents', 'other.ts', 'const cents = 10;', 0.75, false)
        returning id, accepted
      `);
      const candidateMigration = previousEntries.at(-1).tag;
      await copyFile(new URL(`${candidateMigration}.sql`, source), join(folder, `${candidateMigration}.sql`));
      await writeFile(join(folder, 'meta/_journal.json'), JSON.stringify({ ...journal, entries: previousEntries }));
      await migrate(database.db, { migrationsFolder: folder });
      await database.db.update(t.conventions).set({
        evidenceSha: 'a'.repeat(40), evidenceStartLine: 99, evidenceEndLine: 100,
      }).where(eq(t.conventions.status, 'accepted'));

      await runMigrations(url.href);
      const migrated = await database.db.select().from(t.conventions);
      expect(migrated).toHaveLength(2);
      expect(migrated).toEqual(expect.arrayContaining([
        expect.objectContaining({
          id: rows.find((row) => row.accepted)?.id, status: 'accepted',
          rule: 'Use cents', evidencePath: 'old.ts', evidenceSnippet: 'const cents = 42;', confidence: 0.93,
          evidenceSha: null, evidenceStartLine: null, evidenceEndLine: null,
          originalKey: expect.stringMatching(/^[a-f0-9]{64}$/),
        }),
        expect.objectContaining({
          id: rows.find((row) => !row.accepted)?.id, status: 'pending',
          rule: 'Use cents', evidencePath: 'other.ts', evidenceSnippet: 'const cents = 10;', confidence: 0.75,
          originalKey: null,
        }),
      ]));
      await expect(database.db.execute(sql`update conventions set status = 'unknown'`)).rejects.toThrow();
    } finally {
      await database.close();
      await rm(folder, { recursive: true, force: true });
    }
  });

});
