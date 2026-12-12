import { execFileSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectContextFile, ProjectContextList } from '@devdigest/shared';
import { buildApp } from '../src/app.js';
import { SimpleGitClient } from '../src/adapters/git/simple-git.js';
import { DEFAULT_WORKSPACE_NAME, seed } from '../src/db/seed.js';
import * as t from '../src/db/schema.js';
import { loadConfig } from '../src/platform/config.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';

const suite = (await dockerAvailable()) ? describe : describe.skip;
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

/** Counts characters, so expected token counts are the text lengths. */
class CountingTokenizer {
  readonly counted: string[] = [];
  count(text: string): number {
    this.counted.push(text);
    return text.length;
  }
}

const committed: Record<string, string> = {
  'docs/architecture.md': '# Architecture\n\nModule api/ does not import db/ directly.\n',
  'specs/api/public.md': '# Public API\n',
  'INSIGHTS.md': '# Insights\n',
  'server/INSIGHTS.md': '# Server insights\n',
  'pkg/insights/notes.md': 'Notes\n',
  'docs/empty.md': '',
  'src/readme.md': 'not a context document\n',
  'docs/diagram.txt': 'not markdown\n',
  '.github/docs/a.md': 'dot folder\n',
  'docs/.hidden/b.md': 'dot folder below a match\n',
  'node_modules/x/docs/a.md': 'dependency\n',
};

suite('Project context discovery API', () => {
  let pg: PgFixture;
  let app: FastifyInstance;
  let cloneDir: string;
  let clone: string;
  let workspaceId: string;
  let repoId: string;
  let otherRepoId: string;
  let uncloned: string;
  const tokenizer = new CountingTokenizer();

  const write = async (path: string, content: string) => {
    await mkdir(dirname(join(clone, path)), { recursive: true });
    await writeFile(join(clone, path), content);
  };
  const commit = (message: string, ...paths: string[]) => {
    git(clone, 'add', '--', ...(paths.length ? paths : ['.']));
    git(clone, 'commit', '-q', '-m', message);
  };
  const list = async (id = repoId) => {
    const response = await app.inject(`/repos/${id}/context`);
    expect(response.statusCode, response.body).toBe(200);
    return response.json<ProjectContextList>();
  };
  const ready = (body: ProjectContextList) => {
    if (body.status !== 'ready') throw new Error(`Expected a ready list, got ${body.status}`);
    return body;
  };

  beforeAll(async () => {
    pg = await startPg();
    cloneDir = await mkdtemp(join(tmpdir(), 'project-context-test-'));
    const gitClient = new SimpleGitClient(cloneDir);
    clone = gitClient.clonePathFor({ owner: 'fixture', name: 'docs-repo' });
    await mkdir(clone, { recursive: true });
    git(clone, 'init', '-q');
    git(clone, 'config', 'user.email', 'test@example.com');
    git(clone, 'config', 'user.name', 'Project context test');
    for (const [path, content] of Object.entries(committed)) await write(path, content);
    await symlink('architecture.md', join(clone, 'docs/link.md'));
    commit('Fixture');
    // Only the committed HEAD tree counts: this file is never committed.
    await write('docs/draft.md', '# Uncommitted draft\n');

    const { db } = pg.handle;
    await seed(db);
    const [workspace] = await db.select().from(t.workspaces).where(eq(t.workspaces.name, DEFAULT_WORKSPACE_NAME));
    workspaceId = workspace!.id;
    // clone_path stays null: "cloned" is decided from the checkout on disk.
    const [repo, other, missing] = await db.insert(t.repos).values([
      { workspaceId, owner: 'fixture', name: 'docs-repo', fullName: 'fixture/docs-repo' },
      { workspaceId, owner: 'fixture', name: 'other-repo', fullName: 'fixture/other-repo' },
      { workspaceId, owner: 'fixture', name: 'not-cloned', fullName: 'fixture/not-cloned', clonePath: '/nowhere' },
    ]).returning();
    repoId = repo!.id;
    otherRepoId = other!.id;
    uncloned = missing!.id;

    app = await buildApp({
      config: loadConfig({ ...process.env, NODE_ENV: 'test', PROJECT_CONTEXT_PATTERN: '' }),
      db,
      overrides: { git: gitClient, tokenizer },
    });
  });

  afterAll(async () => {
    await app?.close();
    await pg?.stop();
    if (cloneDir) await rm(cloneDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    tokenizer.counted.length = 0;
  });

  it('AC-2: lists the matching Markdown files of the local HEAD tree without dot-folders or node_modules', async () => {
    const body = ready(await list());
    expect(body.pattern).toBe('**/{specs,docs,insights}/**/*.md **/INSIGHTS.md');
    expect(body.limit_tokens).toBe(16000);
    expect(body.documents.map((doc) => doc.path)).toEqual([
      'INSIGHTS.md',
      'docs/architecture.md',
      'docs/empty.md',
      'pkg/insights/notes.md',
      'server/INSIGHTS.md',
      'specs/api/public.md',
    ]);
    const architecture = committed['docs/architecture.md']!;
    expect(body.documents[1]).toEqual({
      path: 'docs/architecture.md',
      name: 'architecture.md',
      folder: 'docs',
      type: 'docs',
      bytes: Buffer.byteLength(architecture),
      tokens: architecture.length,
      used_by: 0,
    });
    expect(body.documents[0]).toMatchObject({ name: 'INSIGHTS.md', folder: '', type: 'insights' });
    expect(body.documents[3]).toMatchObject({ folder: 'pkg/insights', type: 'insights' });
    // An empty file is listed, but it has no token count.
    expect(body.documents[2]).toMatchObject({ bytes: 0, tokens: null });
    expect(body.files).toBe(6);
    expect(body.tokens_total).toBe(
      body.documents.reduce((sum, doc) => sum + (doc.tokens ?? 0), 0),
    );
    expect(Number.isNaN(Date.parse(body.scanned_at))).toBe(false);
    // Only matching files are read.
    expect(tokenizer.counted.some((text) => text.includes('not a context document'))).toBe(false);
  });

  it('AC-5: counts each agent once that attaches a document directly or through an enabled link to an enabled skill', async () => {
    const { db } = pg.handle;
    const doc = (path: string, repo = repoId) => ({ repo_id: repo, path });
    const agent = (name: string, contextAttachments: { repo_id: string; path: string }[] = []) => ({
      workspaceId, name, provider: 'anthropic' as const, model: 'fixture-model', systemPrompt: 'Review.', contextAttachments,
    });
    const skill = (name: string, enabled: boolean, contextAttachments: { repo_id: string; path: string }[]) => ({
      workspaceId, name, description: '', type: 'custom' as const, source: 'manual' as const, body: '', enabled, contextAttachments,
    });
    const [direct, viaSkill, both, disabledLink, disabledSkill, otherRepo] = await db.insert(t.agents).values([
      agent('Direct', [doc('docs/architecture.md'), doc('INSIGHTS.md')]),
      agent('Via skill'),
      agent('Direct and via skill', [doc('docs/architecture.md')]),
      agent('Disabled link'),
      agent('Disabled skill'),
      agent('Other repository', [doc('docs/architecture.md', otherRepoId)]),
    ]).returning();
    const [shared, off, otherRepoSkill] = await db.insert(t.skills).values([
      skill('Shared docs', true, [doc('docs/architecture.md'), doc('specs/api/public.md')]),
      skill('Disabled', false, [doc('pkg/insights/notes.md')]),
      skill('Other repository docs', true, [doc('server/INSIGHTS.md', otherRepoId)]),
    ]).returning();
    await db.insert(t.agentSkills).values([
      { agentId: viaSkill!.id, skillId: shared!.id },
      { agentId: viaSkill!.id, skillId: otherRepoSkill!.id, order: 1 },
      { agentId: both!.id, skillId: shared!.id },
      { agentId: disabledLink!.id, skillId: shared!.id, enabled: false },
      { agentId: disabledSkill!.id, skillId: off!.id },
    ]);
    expect([direct, otherRepo].every(Boolean)).toBe(true);

    const usedBy = Object.fromEntries(ready(await list()).documents.map((d) => [d.path, d.used_by]));
    expect(usedBy).toEqual({
      'INSIGHTS.md': 1,
      'docs/architecture.md': 3,
      'docs/empty.md': 0,
      'pkg/insights/notes.md': 0,
      'server/INSIGHTS.md': 0,
      'specs/api/public.md': 2,
    });
  });

  it('AC-7: refresh rescans the local HEAD and recounts only new blobs; a plain reload uses the last scan', async () => {
    const before = ready(await list());
    tokenizer.counted.length = 0;
    const reload = ready(await list());
    expect(reload.scanned_at).toBe(before.scanned_at);
    expect(tokenizer.counted).toEqual([]);

    const added = '# Added decision\n\nUse integer cents.\n';
    const changed = '# Public API\n\nVersioned under /v2.\n';
    await write('docs/adr/0001-added.md', added);
    await write('specs/api/public.md', changed);
    commit('Add and change documents', 'docs/adr/0001-added.md', 'specs/api/public.md');
    expect(ready(await list()).documents.map((doc) => doc.path)).not.toContain('docs/adr/0001-added.md');

    const response = await app.inject({ method: 'POST', url: `/repos/${repoId}/context/refresh` });
    expect(response.statusCode, response.body).toBe(200);
    const after = ready(response.json<ProjectContextList>());
    expect(Date.parse(after.scanned_at)).toBeGreaterThan(Date.parse(before.scanned_at));
    expect(after.files).toBe(before.files + 1);
    expect(after.documents.find((doc) => doc.path === 'docs/adr/0001-added.md')).toMatchObject({
      name: '0001-added.md', folder: 'docs/adr', type: 'docs', tokens: added.length,
    });
    expect(after.documents.find((doc) => doc.path === 'specs/api/public.md')?.tokens).toBe(changed.length);
    expect(after.tokens_total).toBe(before.tokens_total + added.length + changed.length - '# Public API\n'.length);
    expect(tokenizer.counted.sort()).toEqual([added, changed].sort());
    expect(ready(await list()).scanned_at).toBe(after.scanned_at);
  });

  it('AC-8: previews only listed documents, with the committed text and its token count', async () => {
    const preview = (path: string, id = repoId) =>
      app.inject({ url: `/repos/${id}/context/document`, query: { path } });
    const response = await preview('docs/architecture.md');
    expect(response.statusCode, response.body).toBe(200);
    const architecture = committed['docs/architecture.md']!;
    expect(response.json<ProjectContextFile>()).toEqual({
      path: 'docs/architecture.md', content: architecture, tokens: architecture.length,
    });
    // Listed but not readable as text: no content to show.
    expect((await preview('docs/empty.md')).json<ProjectContextFile>()).toEqual({
      path: 'docs/empty.md', content: null, tokens: null,
    });
    for (const path of [
      'src/readme.md', 'docs/draft.md', 'docs/link.md', '.github/docs/a.md',
      '../docs-repo/docs/architecture.md', '/etc/passwd', 'docs/../src/readme.md',
    ]) {
      const refused = await preview(path);
      expect(refused.statusCode, path).toBe(404);
      expect(refused.body).not.toContain('context document');
    }
    expect((await preview('docs/architecture.md', otherRepoId)).statusCode).toBe(404);
    expect((await preview('docs/architecture.md', '00000000-0000-4000-8000-000000000000')).statusCode).toBe(404);
    expect((await app.inject(`/repos/${repoId}/context/document`)).statusCode).toBe(422);
  });

  it('AC-9: a repository without its own checkout on disk is not cloned, even inside another Git repository', async () => {
    expect(await list(uncloned)).toEqual({
      status: 'not_cloned', pattern: '**/{specs,docs,insights}/**/*.md **/INSIGHTS.md', limit_tokens: 16000,
    });
    // A half-written clone folder without `.git` must not resolve to an enclosing repository.
    await mkdir(join(cloneDir, 'fixture/not-cloned'), { recursive: true });
    await mkdir(join(cloneDir, 'docs'), { recursive: true });
    await writeFile(join(cloneDir, 'docs/enclosing.md'), '# Enclosing repository\n');
    git(cloneDir, 'init', '-q');
    git(cloneDir, 'config', 'user.email', 'test@example.com');
    git(cloneDir, 'config', 'user.name', 'Enclosing');
    git(cloneDir, 'add', '--', 'docs/enclosing.md');
    git(cloneDir, 'commit', '-q', '-m', 'Enclosing');
    try {
      const refreshed = await app.inject({ method: 'POST', url: `/repos/${uncloned}/context/refresh` });
      expect(refreshed.statusCode, refreshed.body).toBe(200);
      expect(refreshed.json<ProjectContextList>().status).toBe('not_cloned');
      expect((await list(uncloned)).status).toBe('not_cloned');
      const preview = await app.inject({ url: `/repos/${uncloned}/context/document`, query: { path: 'docs/enclosing.md' } });
      expect(preview.statusCode).toBe(404);
    } finally {
      await rm(join(cloneDir, '.git'), { recursive: true, force: true });
    }
    const unknown = await app.inject('/repos/00000000-0000-4000-8000-000000000000/context');
    expect(unknown.statusCode).toBe(404);
  });

  it('AC-10: a checkout without matching files gives an empty ready list that names the pattern', async () => {
    const other = join(cloneDir, 'fixture/other-repo');
    await mkdir(join(other, 'src'), { recursive: true });
    git(other, 'init', '-q');
    git(other, 'config', 'user.email', 'test@example.com');
    git(other, 'config', 'user.name', 'Other');
    await writeFile(join(other, 'src/notes.md'), '# Not in a context folder\n');
    await writeFile(join(other, 'README.md'), '# Readme\n');
    git(other, 'add', '--', '.');
    git(other, 'commit', '-q', '-m', 'No context documents');
    const body = ready(await list(otherRepoId));
    expect(body).toMatchObject({
      pattern: '**/{specs,docs,insights}/**/*.md **/INSIGHTS.md', files: 0, tokens_total: 0, documents: [],
    });
    expect(tokenizer.counted).toEqual([]);
  });

  it('AC-11: listing, refresh and preview leave the local copy, its Git metadata and refs unchanged', async () => {
    /** Every file and folder of the checkout, `.git` included, with size and modification time. */
    const snapshot = async () => {
      const entries: string[] = [];
      for (const entry of await readdir(clone, { recursive: true, withFileTypes: true })) {
        const path = join(entry.parentPath, entry.name);
        const stats = await lstat(path);
        entries.push(`${relative(clone, path)} ${stats.size} ${stats.mtimeMs}`);
      }
      return entries.sort();
    };
    const gitState = () => ({
      head: git(clone, 'rev-parse', 'HEAD'),
      refs: git(clone, 'for-each-ref'),
      // Optional locks off: `git status` must not refresh the index itself.
      status: execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], {
        cwd: clone, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
      }),
    });
    const state = gitState();
    const files = await snapshot();

    expect((await app.inject(`/repos/${repoId}/context`)).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: `/repos/${repoId}/context/refresh` })).statusCode).toBe(200);
    const preview = await app.inject({ url: `/repos/${repoId}/context/document`, query: { path: 'docs/architecture.md' } });
    expect(preview.statusCode).toBe(200);

    expect(await snapshot()).toEqual(files);
    expect(gitState()).toEqual(state);
    expect(state.status).toContain('?? docs/draft.md');
  });
});
