import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentContextAttachments, ProjectContextList } from '@devdigest/shared';
import { buildApp } from '../src/app.js';
import { SimpleGitClient } from '../src/adapters/git/simple-git.js';
import { MockGitHubClient } from '../src/adapters/mocks.js';
import { seed } from '../src/db/seed.js';
import * as t from '../src/db/schema.js';
import { loadConfig } from '../src/platform/config.js';
import { createReviewQueue } from '../src/modules/reviews/repository/run.repo.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';

/**
 * The rule "an agent gets a skill's documents only through an enabled link to
 * an enabled skill, in link order" is implemented three times: the agent's
 * Context tab (`inherited`), the page's "Used by N agents" count and the launch
 * snapshot of a review run. One fixture with every case pins all three to the
 * same answer, so a drift in one copy fails here.
 */

const suite = (await dockerAvailable()) ? describe : describe.skip;
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

/** Counts characters, so the page does not depend on the real tokenizer. */
const tokenizer = { count: (text: string) => text.length };

const repoFiles = [
  'docs/direct.md',
  'docs/shared.md',
  'docs/first.md',
  'docs/second.md',
  'docs/disabled-skill.md',
  'docs/disabled-link.md',
  'docs/unused.md',
  'docs/upper.md',
];

type Origin = 'agent' | { skill_id: string; skill_name: string };

suite('Project context: Context tab, page and launch snapshot agree', () => {
  let pg: PgFixture;
  let app: FastifyInstance;
  let cloneDir: string;
  let workspaceId: string;
  let repoId: string;
  let otherRepoId: string;
  let prId: string;
  let agent: typeof t.agents.$inferSelect;
  let skills: Record<'first' | 'second' | 'disabledSkill' | 'disabledLink', typeof t.skills.$inferSelect>;

  beforeAll(async () => {
    pg = await startPg();
    const { db } = pg.handle;
    cloneDir = await mkdtemp(join(tmpdir(), 'project-context-consistency-'));
    const gitClient = new SimpleGitClient(cloneDir);
    const clone = gitClient.clonePathFor({ owner: 'fixture', name: 'docs-repo' });
    await mkdir(clone, { recursive: true });
    git(clone, 'init', '-q');
    git(clone, 'config', 'user.email', 'test@example.com');
    git(clone, 'config', 'user.name', 'Consistency test');
    for (const path of repoFiles) {
      await mkdir(dirname(join(clone, path)), { recursive: true });
      await writeFile(join(clone, path), `# ${path}\n`);
    }
    git(clone, 'add', '--', '.');
    git(clone, 'commit', '-q', '-m', 'Fixture');

    ({ workspaceId } = await seed(db));
    const [repo, other] = await db.insert(t.repos).values([
      { workspaceId, owner: 'fixture', name: 'docs-repo', fullName: 'fixture/docs-repo' },
      { workspaceId, owner: 'fixture', name: 'other-repo', fullName: 'fixture/other-repo' },
    ]).returning();
    repoId = repo!.id;
    otherRepoId = other!.id;
    const doc = (path: string, repo = repoId) => ({ repo_id: repo, path });

    [agent] = (await db.insert(t.agents).values({
      workspaceId,
      name: 'Consistency agent',
      provider: 'openai',
      model: 'gpt-4o-mini',
      systemPrompt: 'Review the diff.',
      // docs/shared.md is also attached through the second skill. docs/upper.md
      // names the repository in upper case, as a row written outside the API may.
      contextAttachments: [
        doc('docs/direct.md'), doc('docs/other.md', otherRepoId), doc('docs/shared.md'),
        doc('docs/upper.md', repoId.toUpperCase()),
      ],
    }).returning()) as [typeof t.agents.$inferSelect];

    const skill = (name: string, contextAttachments: { repo_id: string; path: string }[], enabled = true) => ({
      workspaceId, name, description: `${name}.`, type: 'custom' as const, source: 'manual' as const,
      body: `Follow ${name}.`, enabled, contextAttachments,
    });
    // Inserted in the reverse of their link order, so insertion order cannot pass for link order.
    const [second, first, disabledSkill, disabledLink] = await db.insert(t.skills).values([
      skill('Second skill', [doc('docs/second.md'), doc('docs/shared.md'), doc('docs/other-skill.md', otherRepoId)]),
      skill('First skill', [doc('docs/first.md'), doc('docs/second.md')]),
      skill('Disabled skill', [doc('docs/disabled-skill.md')], false),
      skill('Disabled link skill', [doc('docs/disabled-link.md')]),
    ]).returning();
    skills = { first: first!, second: second!, disabledSkill: disabledSkill!, disabledLink: disabledLink! };
    await db.insert(t.agentSkills).values([
      // The excluded links come first, so including either one would change every order.
      { agentId: agent.id, skillId: disabledSkill!.id, order: 0 },
      { agentId: agent.id, skillId: disabledLink!.id, order: 0, enabled: false },
      { agentId: agent.id, skillId: first!.id, order: 1 },
      { agentId: agent.id, skillId: second!.id, order: 2 },
    ]);

    const [pr] = await db.insert(t.pullRequests).values({
      workspaceId,
      repoId,
      number: 1,
      title: 'Consistency',
      author: 'fixture',
      branch: 'feature',
      base: 'main',
      headSha: 'a'.repeat(40),
      baseSha: 'b'.repeat(40),
      additions: 0,
      deletions: 0,
      filesCount: 0,
      status: 'needs_review',
    }).returning();
    prId = pr!.id;

    app = await buildApp({
      config: loadConfig({ ...process.env, NODE_ENV: 'test', PROJECT_CONTEXT_PATTERN: '' }),
      db,
      overrides: { git: gitClient, github: new MockGitHubClient(), tokenizer },
    });
  });

  afterAll(async () => {
    await app?.close();
    await pg?.stop();
    if (cloneDir) await rm(cloneDir, { recursive: true, force: true });
  });

  it('agrees on which documents an agent gets from which skill, and in what order', async () => {
    const origin = (key: keyof typeof skills): Origin => ({ skill_id: skills[key].id, skill_name: skills[key].name });

    // (a) The agent's Context tab.
    const contextResponse = await app.inject(`/agents/${agent.id}/context`);
    expect(contextResponse.statusCode, contextResponse.body).toBe(200);
    const context = contextResponse.json<AgentContextAttachments>();
    // The tab returns repository IDs in canonical lower case.
    expect(context.attachments).toEqual(
      agent.contextAttachments.map(({ repo_id, path }) => ({ repo_id: repo_id.toLowerCase(), path })),
    );
    expect(context.inherited).toEqual([
      { repo_id: repoId, path: 'docs/first.md', ...origin('first') },
      { repo_id: repoId, path: 'docs/second.md', ...origin('first') },
      { repo_id: repoId, path: 'docs/second.md', ...origin('second') },
      { repo_id: repoId, path: 'docs/shared.md', ...origin('second') },
      { repo_id: otherRepoId, path: 'docs/other-skill.md', ...origin('second') },
    ]);

    // (c) The launch snapshot of a queued review run on a PR of the repository.
    const enqueued = await createReviewQueue(pg.handle.db)(workspaceId, prId, [
      { id: agent.id, provider: agent.provider, model: agent.model },
    ]);
    expect(enqueued?.queued).toHaveLength(1);
    const snapshot = enqueued!.queued[0]!.contextAttachments;
    expect(snapshot).toEqual([
      { path: 'docs/direct.md', origin: 'agent' },
      { path: 'docs/shared.md', origin: 'agent' },
      { path: 'docs/upper.md', origin: 'agent' },
      { path: 'docs/first.md', origin: origin('first') },
      { path: 'docs/second.md', origin: origin('first') },
    ]);

    // (a) and (c) agree: the Context tab's rows in the PR's repository, direct
    // first and then inherited, with the first position of each path kept, are
    // exactly the snapshot, origin and order included.
    const seen = new Set<string>();
    const fromContext: { path: string; origin: Origin }[] = [];
    for (const { repo_id, path, origin: rowOrigin } of [
      ...context.attachments.map((row) => ({ ...row, origin: 'agent' as Origin })),
      ...context.inherited.map(({ skill_id, skill_name, ...row }) => ({ ...row, origin: { skill_id, skill_name } })),
    ]) {
      if (repo_id.toLowerCase() !== repoId.toLowerCase() || seen.has(path)) continue;
      seen.add(path);
      fromContext.push({ path, origin: rowOrigin });
    }
    expect(snapshot).toEqual(fromContext);

    // (b) The page counts this agent once for each document it gets in the
    // repository, directly or through a skill, and for nothing else.
    const page = await app.inject(`/repos/${repoId}/context`);
    expect(page.statusCode, page.body).toBe(200);
    const list = page.json<ProjectContextList>();
    if (list.status !== 'ready') throw new Error(`Expected a ready list, got ${list.status}`);
    const usedBy = Object.fromEntries(list.documents.map(({ path, used_by }) => [path, used_by]));
    expect(usedBy).toEqual({
      'docs/direct.md': 1,
      'docs/shared.md': 1,
      'docs/first.md': 1,
      'docs/second.md': 1,
      'docs/disabled-skill.md': 0,
      'docs/disabled-link.md': 0,
      'docs/unused.md': 0,
      'docs/upper.md': 1,
    });
    // (b) agrees with (a) and (c): the used documents are the snapshot's paths,
    // and every document the Context tab shows in this repository is counted.
    const used = Object.keys(usedBy).filter((path) => usedBy[path]! > 0).sort();
    expect(used).toEqual(snapshot.map(({ path }) => path).sort());
    expect(used).toEqual([...seen].sort());
  });
});
