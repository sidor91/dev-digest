import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { count, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentContextAttachments, ContextAttachment, ContextAttachments } from '@devdigest/shared';
import { buildApp } from '../src/app.js';
import { SimpleGitClient } from '../src/adapters/git/simple-git.js';
import { MockGitHubClient } from '../src/adapters/mocks.js';
import { createDb } from '../src/db/client.js';
import { seed } from '../src/db/seed.js';
import * as t from '../src/db/schema.js';
import { loadConfig } from '../src/platform/config.js';
import { ContextAttachmentService } from '../src/modules/project-context/application/attachments.js';
import { attachmentRoutes } from '../src/modules/project-context/http/attachment-routes.js';
import { createAttachmentStore } from '../src/modules/project-context/infrastructure/attachments-store.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';

const suite = (await dockerAvailable()) ? describe : describe.skip;
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

const docsRepoFiles: Record<string, string> = {
  'docs/architecture.md': '# Architecture\n\nModule api/ does not import db/ directly.\n',
  'docs/style.md': '# Style\n',
  'specs/api/public.md': '# Public API\n',
  'INSIGHTS.md': '# Insights\n',
  'src/readme.md': 'not a context document\n',
};
const otherRepoFiles: Record<string, string> = {
  'docs/other.md': '# Other repository\n',
};

suite('Agent and skill context attachments API', () => {
  let pg: PgFixture;
  let app: FastifyInstance;
  let cloneDir: string;
  let docsClone: string;
  let workspaceId: string;
  let repoId: string;
  let otherRepoId: string;
  let unclonedRepoId: string;
  let foreignRepoId: string;
  let gitClient: SimpleGitClient;

  const writeAndCommit = async (clone: string, files: Record<string, string>, message: string) => {
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(clone, path)), { recursive: true });
      await writeFile(join(clone, path), content);
    }
    git(clone, 'add', '--', '.');
    git(clone, 'commit', '-q', '-m', message);
  };
  const initClone = async (clone: string, files: Record<string, string>) => {
    await mkdir(clone, { recursive: true });
    git(clone, 'init', '-q');
    git(clone, 'config', 'user.email', 'test@example.com');
    git(clone, 'config', 'user.name', 'Context attachments test');
    await writeAndCommit(clone, files, 'Fixture');
  };

  const createAgent = async (name: string) => {
    const response = await app.inject({
      method: 'POST',
      url: '/agents',
      payload: { name, provider: 'openai', model: 'gpt-4o-mini', system_prompt: 'Review the diff.' },
    });
    expect(response.statusCode, response.body).toBe(201);
    return response.json<{ id: string }>().id;
  };
  const createSkill = async (name: string) => {
    const response = await app.inject({
      method: 'POST',
      url: '/skills',
      payload: { name, description: `${name} description`, type: 'custom', body: `${name} body` },
    });
    expect(response.statusCode, response.body).toBe(201);
    return response.json<{ id: string }>().id;
  };
  const put = (url: string, attachments: ContextAttachment[]) =>
    app.inject({ method: 'PUT', url, payload: { attachments } });
  const storedAgent = async (id: string) => {
    const [row] = await pg.handle.db.select().from(t.agents).where(eq(t.agents.id, id));
    return row!;
  };
  const storedSkill = async (id: string) => {
    const [row] = await pg.handle.db.select().from(t.skills).where(eq(t.skills.id, id));
    return row!;
  };

  beforeAll(async () => {
    pg = await startPg();
    cloneDir = await mkdtemp(join(tmpdir(), 'context-attachments-test-'));
    gitClient = new SimpleGitClient(cloneDir);
    docsClone = gitClient.clonePathFor({ owner: 'fixture', name: 'docs-repo' });
    await initClone(docsClone, docsRepoFiles);
    await initClone(gitClient.clonePathFor({ owner: 'fixture', name: 'other-repo' }), otherRepoFiles);
    // The foreign workspace's repository has a checkout too, so only the workspace check rejects it.
    await initClone(gitClient.clonePathFor({ owner: 'foreign', name: 'docs-repo' }), docsRepoFiles);

    const { db } = pg.handle;
    ({ workspaceId } = await seed(db));
    const [foreignWorkspace] = await db.insert(t.workspaces).values({ name: 'foreign workspace' }).returning();
    const [repo, other, uncloned] = await db.insert(t.repos).values([
      { workspaceId, owner: 'fixture', name: 'docs-repo', fullName: 'fixture/docs-repo' },
      { workspaceId, owner: 'fixture', name: 'other-repo', fullName: 'fixture/other-repo' },
      { workspaceId, owner: 'fixture', name: 'not-cloned', fullName: 'fixture/not-cloned' },
    ]).returning();
    const [foreign] = await db.insert(t.repos).values({
      workspaceId: foreignWorkspace!.id, owner: 'foreign', name: 'docs-repo', fullName: 'foreign/docs-repo',
    }).returning();
    repoId = repo!.id;
    otherRepoId = other!.id;
    unclonedRepoId = uncloned!.id;
    foreignRepoId = foreign!.id;

    app = await buildApp({
      config: loadConfig({ ...process.env, NODE_ENV: 'test', PROJECT_CONTEXT_PATTERN: '' }),
      db,
      overrides: { git: gitClient, github: new MockGitHubClient() },
    });
  });

  afterAll(async () => {
    await app?.close();
    await pg?.stop();
    if (cloneDir) await rm(cloneDir, { recursive: true, force: true });
  });

  it('AC-14: check, uncheck and reorder store exactly the ordered (repo_id, path) pairs of an agent and a skill', async () => {
    const agentId = await createAgent('Attachment order agent');
    const agentUrl = `/agents/${agentId}/context`;

    const empty = await app.inject(agentUrl);
    expect(empty.statusCode, empty.body).toBe(200);
    expect(empty.json<AgentContextAttachments>()).toEqual({ attachments: [], inherited: [] });

    const checked: ContextAttachment[] = [
      { repo_id: repoId, path: 'docs/architecture.md' },
      { repo_id: otherRepoId, path: 'docs/other.md' },
      { repo_id: repoId, path: 'specs/api/public.md' },
    ];
    const saved = await put(agentUrl, checked);
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json<AgentContextAttachments>()).toEqual({ attachments: checked, inherited: [] });
    // The row holds only the ordered pairs: no document text, no other keys.
    expect((await storedAgent(agentId)).contextAttachments).toEqual(checked);

    // Uncheck one document and reorder the rest in a single save.
    const reordered = [checked[2]!, checked[0]!];
    const changed = await put(agentUrl, reordered);
    expect(changed.statusCode, changed.body).toBe(200);
    expect((await storedAgent(agentId)).contextAttachments).toEqual(reordered);
    expect((await app.inject(agentUrl)).json<AgentContextAttachments>().attachments).toEqual(reordered);

    // An upper-case repository ID is stored in the canonical lower-case form,
    // so run-time filtering by the PR's repository matches it.
    const upper = await put(agentUrl, [{ repo_id: repoId.toUpperCase(), path: 'INSIGHTS.md' }]);
    expect(upper.statusCode, upper.body).toBe(200);
    expect((await storedAgent(agentId)).contextAttachments).toEqual([{ repo_id: repoId, path: 'INSIGHTS.md' }]);

    const skillId = await createSkill('Attachment order skill');
    const skillUrl = `/skills/${skillId}/context`;
    expect((await app.inject(skillUrl)).json<ContextAttachments>()).toEqual({ attachments: [] });
    const skillSaved = await put(skillUrl, checked);
    expect(skillSaved.statusCode, skillSaved.body).toBe(200);
    expect(skillSaved.json<ContextAttachments>()).toEqual({ attachments: checked });
    expect((await storedSkill(skillId)).contextAttachments).toEqual(checked);
    const skillReordered = [checked[1]!, checked[0]!];
    expect((await put(skillUrl, skillReordered)).statusCode).toBe(200);
    expect((await storedSkill(skillId)).contextAttachments).toEqual(skillReordered);
    expect((await app.inject(skillUrl)).json<ContextAttachments>()).toEqual({ attachments: skillReordered });
    // Unchecking everything stores an empty list.
    expect((await put(skillUrl, [])).statusCode).toBe(200);
    expect((await storedSkill(skillId)).contextAttachments).toEqual([]);
  });

  it('AC-15: an attachment change keeps the agent and skill version and adds no version entry', async () => {
    const { db } = pg.handle;
    const agentId = await createAgent('Versioned agent');
    const skillId = await createSkill('Versioned skill');
    const agentVersions = async () =>
      (await db.select({ n: count() }).from(t.agentVersions).where(eq(t.agentVersions.agentId, agentId)))[0]!.n;
    const skillVersions = async () =>
      (await db.select({ n: count() }).from(t.skillVersions).where(eq(t.skillVersions.skillId, skillId)))[0]!.n;
    const agentBefore = await storedAgent(agentId);
    const skillBefore = await storedSkill(skillId);
    const agentEntries = await agentVersions();
    const skillEntries = await skillVersions();

    const attachments = [{ repo_id: repoId, path: 'docs/style.md' }];
    for (const list of [attachments, []]) {
      expect((await put(`/agents/${agentId}/context`, list)).statusCode).toBe(200);
      expect((await put(`/skills/${skillId}/context`, list)).statusCode).toBe(200);
    }

    const agentAfter = await storedAgent(agentId);
    const skillAfter = await storedSkill(skillId);
    expect(agentAfter.version).toBe(agentBefore.version);
    expect(skillAfter.version).toBe(skillBefore.version);
    expect(await agentVersions()).toBe(agentEntries);
    expect(await skillVersions()).toBe(skillEntries);
    // The last save restored the empty list, so the rows are unchanged as a whole.
    expect(agentAfter).toEqual(agentBefore);
    expect(skillAfter).toEqual(skillBefore);
  });

  it('AC-16: an unknown path, unknown repository or duplicate is a validation error and leaves the stored list unchanged', async () => {
    const { db } = pg.handle;
    const agentId = await createAgent('Validated agent');
    const skillId = await createSkill('Validated skill');
    const agentUrl = `/agents/${agentId}/context`;
    const skillUrl = `/skills/${skillId}/context`;
    const valid = { repo_id: repoId, path: 'docs/architecture.md' };
    // A stored pair whose document has left the repository since it was attached.
    const stale = { repo_id: repoId, path: 'docs/removed.md' };
    await db.update(t.agents).set({ contextAttachments: [valid, stale] }).where(eq(t.agents.id, agentId));
    await db.update(t.skills).set({ contextAttachments: [stale] }).where(eq(t.skills.id, skillId));

    const invalid: { name: string; list: ContextAttachment[]; problem: Record<string, unknown> }[] = [
      {
        name: 'a file outside the pattern',
        list: [valid, { repo_id: repoId, path: 'src/readme.md' }],
        problem: { index: 1, path: 'src/readme.md', reason: 'unknown_path' },
      },
      {
        name: 'a path absent from the repository',
        list: [{ repo_id: repoId, path: 'docs/absent.md' }, valid],
        problem: { index: 0, path: 'docs/absent.md', reason: 'unknown_path' },
      },
      {
        name: 'a document of another repository',
        list: [{ repo_id: otherRepoId, path: 'docs/architecture.md' }],
        problem: { index: 0, repo_id: otherRepoId, reason: 'unknown_path' },
      },
      {
        name: 'a repository without a local copy',
        list: [{ repo_id: unclonedRepoId, path: 'docs/architecture.md' }],
        problem: { index: 0, repo_id: unclonedRepoId, reason: 'unknown_path' },
      },
      {
        name: 'a repository that does not exist',
        list: [{ repo_id: '00000000-0000-4000-8000-000000000000', path: 'docs/architecture.md' }],
        problem: { index: 0, reason: 'unknown_repo' },
      },
      {
        name: "another workspace's repository",
        list: [{ repo_id: foreignRepoId, path: 'docs/architecture.md' }],
        problem: { index: 0, repo_id: foreignRepoId, reason: 'unknown_repo' },
      },
      {
        name: 'a duplicate pair',
        list: [valid, stale, { repo_id: repoId.toUpperCase(), path: 'docs/architecture.md' }],
        problem: { index: 2, repo_id: repoId, path: 'docs/architecture.md', reason: 'duplicate' },
      },
    ];
    for (const { name, list, problem } of invalid) {
      for (const [url, before] of [[agentUrl, [valid, stale]], [skillUrl, [stale]]] as const) {
        const response = await put(url, list);
        expect(response.statusCode, `${name}: ${response.body}`).toBe(422);
        const body = response.json<{ error: { code: string; message: string; details: { problems: unknown[] } } }>();
        expect(body.error.code).toBe('validation_error');
        expect(body.error.details.problems, name).toEqual([expect.objectContaining(problem)]);
        const stored = url === agentUrl
          ? (await storedAgent(agentId)).contextAttachments
          : (await storedSkill(skillId)).contextAttachments;
        expect(stored, name).toEqual(before);
      }
    }

    // A stale pair that is already stored is kept; only new pairs are checked.
    const kept = await put(agentUrl, [stale, valid]);
    expect(kept.statusCode, kept.body).toBe(200);
    expect((await storedAgent(agentId)).contextAttachments).toEqual([stale, valid]);
    expect((await put(skillUrl, [valid, stale])).statusCode).toBe(200);
    expect((await storedSkill(skillId)).contextAttachments).toEqual([valid, stale]);

    // Validation uses a fresh listing, not the page's cached scan.
    expect((await app.inject(`/repos/${repoId}/context`)).statusCode).toBe(200);
    await writeAndCommit(docsClone, { 'docs/added.md': '# Added after the page was listed\n' }, 'Add a document');
    const added = { repo_id: repoId, path: 'docs/added.md' };
    const fresh = await put(agentUrl, [stale, valid, added]);
    expect(fresh.statusCode, fresh.body).toBe(200);
    expect((await storedAgent(agentId)).contextAttachments).toEqual([stale, valid, added]);
  });

  it('AC-17: the agent read returns inherited attachments of enabled links to enabled skills in link order', async () => {
    const agentId = await createAgent('Inheriting agent');
    const first = await createSkill('First linked skill');
    const second = await createSkill('Second linked skill');
    const disabledSkill = await createSkill('Disabled skill');
    const disabledLink = await createSkill('Disabled link skill');
    const style = { repo_id: repoId, path: 'docs/style.md' };
    const architecture = { repo_id: repoId, path: 'docs/architecture.md' };
    const other = { repo_id: otherRepoId, path: 'docs/other.md' };
    const insights = { repo_id: repoId, path: 'INSIGHTS.md' };
    for (const [skillId, list] of [
      [first, [architecture, other]],
      [second, [style]],
      [disabledSkill, [insights]],
      [disabledLink, [insights]],
    ] as const) {
      expect((await put(`/skills/${skillId}/context`, [...list])).statusCode).toBe(200);
    }
    const linked = await app.inject({
      method: 'POST',
      url: `/agents/${agentId}/skills`,
      payload: { links: [
        { skill_id: first, enabled: true },
        { skill_id: disabledLink, enabled: false },
        { skill_id: disabledSkill, enabled: true },
        { skill_id: second, enabled: true },
      ] },
    });
    expect(linked.statusCode, linked.body).toBe(200);
    const disabled = await app.inject({ method: 'PATCH', url: `/skills/${disabledSkill}`, payload: { enabled: false } });
    expect(disabled.statusCode, disabled.body).toBe(200);
    const direct = [style];
    expect((await put(`/agents/${agentId}/context`, direct)).statusCode).toBe(200);

    const expected: AgentContextAttachments = {
      attachments: direct,
      inherited: [
        { ...architecture, skill_id: first, skill_name: 'First linked skill' },
        { ...other, skill_id: first, skill_name: 'First linked skill' },
        // A document attached both directly and through a skill is listed in both places.
        { ...style, skill_id: second, skill_name: 'Second linked skill' },
      ],
    };
    const read = await app.inject(`/agents/${agentId}/context`);
    expect(read.statusCode, read.body).toBe(200);
    expect(read.json<AgentContextAttachments>()).toEqual(expected);
    // A save answers with the same view.
    expect((await put(`/agents/${agentId}/context`, direct)).json<AgentContextAttachments>()).toEqual(expected);

    // Reordering the links reorders the inherited rows.
    await app.inject({
      method: 'POST',
      url: `/agents/${agentId}/skills`,
      payload: { links: [{ skill_id: second, enabled: true }, { skill_id: first, enabled: true }] },
    });
    expect((await app.inject(`/agents/${agentId}/context`)).json<AgentContextAttachments>().inherited.map(
      (row) => row.skill_name,
    )).toEqual(['Second linked skill', 'First linked skill', 'First linked skill']);
  });

  it('a save checks new pairs without holding its transaction open, so it completes with a single pooled connection', async () => {
    const agentId = await createAgent('Single connection agent');
    // With one connection, any database or Git work done while the row-locking
    // transaction holds that connection would wait for it forever.
    const single = createDb(pg.url, { max: 1 });
    const singleApp = await buildApp({
      config: loadConfig({ ...process.env, NODE_ENV: 'test', PROJECT_CONTEXT_PATTERN: '' }),
      db: single.db,
      overrides: { git: gitClient, github: new MockGitHubClient() },
    });
    try {
      const attachments = [{ repo_id: repoId, path: 'docs/style.md' }];
      const save = singleApp.inject({ method: 'PUT', url: `/agents/${agentId}/context`, payload: { attachments } });
      save.catch(() => undefined);
      const outcome = await Promise.race([
        save.then((response) => response.statusCode),
        new Promise<'timed out'>((resolve) => setTimeout(() => resolve('timed out'), 5_000)),
      ]);
      expect(outcome).toBe(200);
      expect((await storedAgent(agentId)).contextAttachments).toEqual(attachments);
    } finally {
      await single.close();
      await singleApp.close();
    }
  }, 20_000);

  it('a save lists only the repositories of new pairs, so a broken local copy does not block unrelated edits', async () => {
    const { db } = pg.handle;
    const brokenClone = gitClient.clonePathFor({ owner: 'fixture', name: 'broken-repo' });
    await initClone(brokenClone, { 'docs/kept.md': '# Kept\n' });
    // HEAD still resolves, but listing its tree fails: the root tree object is gone.
    const tree = git(brokenClone, 'rev-parse', 'HEAD^{tree}');
    await unlink(join(brokenClone, '.git', 'objects', tree.slice(0, 2), tree.slice(2)));
    const [broken] = await db.insert(t.repos).values({
      workspaceId, owner: 'fixture', name: 'broken-repo', fullName: 'fixture/broken-repo',
    }).returning();
    const kept = { repo_id: broken!.id, path: 'docs/kept.md' };
    const agentId = await createAgent('Broken repository agent');
    await db.update(t.agents).set({ contextAttachments: [kept] }).where(eq(t.agents.id, agentId));

    const added = { repo_id: repoId, path: 'docs/style.md' };
    const saved = await put(`/agents/${agentId}/context`, [added, kept]);
    expect(saved.statusCode, saved.body).toBe(200);
    expect((await storedAgent(agentId)).contextAttachments).toEqual([added, kept]);
  });

  it('a save whose stored list changed before the lock answers 409 conflict and writes nothing', async () => {
    const agentId = await createAgent('Racing agent');
    const skillId = await createSkill('Racing skill');
    const pair = { repo_id: repoId, path: 'docs/style.md' };
    // The real store, except that its unlocked read still sees the pair as
    // stored, as if another save removed it just before this one took the lock.
    const real = createAttachmentStore(pg.handle.db);
    const listed: string[] = [];
    const attachments = new ContextAttachmentService({
      store: { ...real, attachments: async () => [{ repoId: pair.repo_id, path: pair.path }] },
      listPaths: async (_workspace, id) => {
        listed.push(id);
        return new Set([pair.path]);
      },
    });
    const raceApp = await buildApp({
      config: loadConfig({ ...process.env, NODE_ENV: 'test', PROJECT_CONTEXT_PATTERN: '' }),
      db: pg.handle.db,
      overrides: { git: gitClient, github: new MockGitHubClient() },
    });
    // Mounted under a prefix next to the real module, with the app's error handler.
    await raceApp.register(attachmentRoutes, { prefix: '/race', attachments, workspaceId: async () => workspaceId });
    try {
      for (const url of [`/race/agents/${agentId}/context`, `/race/skills/${skillId}/context`]) {
        const response = await raceApp.inject({ method: 'PUT', url, payload: { attachments: [pair] } });
        expect(response.statusCode, `${url}: ${response.body}`).toBe(409);
        expect(response.json()).toEqual({
          error: { code: 'conflict', message: 'The attachments changed while saving. Try saving again.' },
        });
      }
      expect(listed).toEqual([]);
      expect((await storedAgent(agentId)).contextAttachments).toEqual([]);
      expect((await storedSkill(skillId)).contextAttachments).toEqual([]);
    } finally {
      await raceApp.close();
    }
  });

  it('AC-16: an unknown or foreign agent or skill is not found', async () => {
    const { db } = pg.handle;
    const [foreignWorkspace] = await db.insert(t.workspaces).values({ name: 'owner check workspace' }).returning();
    const [foreignAgent] = await db.insert(t.agents).values({
      workspaceId: foreignWorkspace!.id, name: 'Foreign', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'x',
    }).returning();
    const [foreignSkill] = await db.insert(t.skills).values({
      workspaceId: foreignWorkspace!.id, name: 'Foreign', description: 'x', type: 'custom', source: 'manual', body: 'x',
    }).returning();
    const unknown = '00000000-0000-4000-8000-000000000001';
    for (const url of [
      `/agents/${unknown}/context`, `/skills/${unknown}/context`,
      `/agents/${foreignAgent!.id}/context`, `/skills/${foreignSkill!.id}/context`,
    ]) {
      expect((await app.inject(url)).statusCode, url).toBe(404);
      expect((await put(url, [{ repo_id: repoId, path: 'docs/style.md' }])).statusCode, url).toBe(404);
    }
    const [unchanged] = await db.select().from(t.agents).where(eq(t.agents.id, foreignAgent!.id));
    expect(unchanged!.contextAttachments).toEqual([]);
  });
});
