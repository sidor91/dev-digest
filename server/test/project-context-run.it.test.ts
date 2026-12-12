import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  PROJECT_CONTEXT_HEADING,
  PROJECT_CONTEXT_PREAMBLE,
  projectContextSegments,
} from '@devdigest/reviewer-core';
import type { Review, RunTrace, StructuredRequest } from '@devdigest/shared';
import { startPg, dockerAvailable, type PgFixture } from './helpers/pg.js';
import { buildApp } from '../src/app.js';
import { loadConfig, type AppConfig } from '../src/platform/config.js';
import { seed } from '../src/db/seed.js';
import { SimpleGitClient } from '../src/adapters/git/simple-git.js';
import { MockEmbedder, MockGitHubClient, MockLLMProvider, MockSecretsProvider } from '../src/adapters/mocks.js';
import * as t from '../src/db/schema.js';

/**
 * T7 — project context documents in review runs, end to end: launch snapshot
 * in Postgres, reads through the real Git adapter on a temp upstream, the
 * prompt sent to the (mock) model, the run log and the saved trace.
 *
 * The upstream has `main` (what a fresh local copy checks out) and a PR head
 * commit published only as `refs/pull/7/head`, so the local copy has to fetch
 * the PR head before it can read at the head.
 */

const hasDocker = await dockerAvailable();
const d = hasDocker ? describe : describe.skip;

const config = (patch: Partial<AppConfig> = {}): AppConfig => ({
  ...loadConfig({ ...process.env, NODE_ENV: 'test' } as NodeJS.ProcessEnv),
  ...patch,
});

const REVIEW: Review = { verdict: 'comment', summary: 'Looks fine.', score: 95, findings: [] };

/** Counts characters, so expected token counts are easy to read. */
const tokenizer = { count: (text: string) => text.length };

const BIG_BYTES = 2 * 1024 * 1024 + 1;
const PR_NUMBER = 7;

const runGit = (cwd: string, args: string[], input?: string) =>
  execFileSync('git', args, { cwd, input, stdio: 'pipe', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
    .toString()
    .trim();

const PATCH_CONFIG = '@@ -10,3 +10,4 @@\n   port: 3000,\n+  stripeKey: "sk_live_xxx",\n   redisUrl: x,';
const PATCH_SERVER = '@@ -1,2 +1,3 @@\n import x from "y";\n+const limit = 10;\n export default x;';

d('project context in review runs (Testcontainers pg + temp Git)', () => {
  let pg: PgFixture;
  let workspaceId: string;
  let work: string;
  let upstream: string;
  let cloneDir: string;
  let headSha: string;
  let baseSha: string;
  let seq = 0;

  beforeAll(async () => {
    pg = await startPg();
    await seed(pg.handle.db);
    const [ws] = await pg.handle.db.select().from(t.workspaces);
    workspaceId = ws!.id;

    work = await mkdtemp(join(tmpdir(), 'dd-project-context-run-'));
    upstream = join(work, 'upstream');
    cloneDir = join(work, 'clones');
    await mkdir(join(upstream, 'docs'), { recursive: true });
    await mkdir(join(upstream, 'specs'), { recursive: true });
    const git = (...args: string[]) => runGit(upstream, ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args]);
    git('init', '-q', '-b', 'main');
    await writeFile(join(upstream, 'docs', 'a.md'), 'base A\n');
    await writeFile(join(upstream, 'docs', 'b.md'), 'rule B\n');
    await writeFile(join(upstream, 'docs', 'deleted.md'), 'removed by the PR\n');
    await writeFile(join(upstream, 'docs', 'empty.md'), '');
    await writeFile(join(upstream, 'docs', 'latin1.md'), Buffer.from('# café\n', 'latin1'));
    await writeFile(join(upstream, 'docs', 'big.md'), 'x'.repeat(BIG_BYTES));
    await writeFile(join(upstream, 'docs', 'd.md'), 'disabled D\n');
    await writeFile(join(upstream, 'specs', 'c.md'), 'C\n');
    git('-c', 'core.autocrlf=false', 'add', '-A');
    git('commit', '-q', '-m', 'base');
    baseSha = git('rev-parse', 'HEAD');

    git('checkout', '-q', '--detach');
    await writeFile(join(upstream, 'docs', 'a.md'), 'head A\n');
    await rm(join(upstream, 'docs', 'deleted.md'));
    await writeFile(join(upstream, 'docs', 'new.md'), 'added by the PR\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'pr head');
    headSha = git('rev-parse', 'HEAD');
    git('update-ref', `refs/pull/${PR_NUMBER}/head`, headSha);
    git('checkout', '-q', 'main');
  });

  afterAll(async () => {
    await pg?.stop();
    if (work) await rm(work, { recursive: true, force: true });
  });

  /** A fresh local copy of `main` (without the PR head) plus its repo and PR rows. */
  async function setupRepo(opts: { headSha?: string; number?: number; twoFiles?: boolean } = {}) {
    const db = pg.handle.db;
    const name = `context-run-${seq++}`;
    await new SimpleGitClient(cloneDir).clone({ owner: 'acme', name }, `file://${upstream}`);
    const [repo] = await db.insert(t.repos)
      .values({ workspaceId, owner: 'acme', name, fullName: `acme/${name}` })
      .returning();
    const [pr] = await db.insert(t.pullRequests).values({
      workspaceId,
      repoId: repo!.id,
      number: opts.number ?? PR_NUMBER,
      title: 'Add rate limiting',
      author: 'marisa.koch',
      branch: 'feat/rl',
      base: 'main',
      headSha: opts.headSha ?? headSha,
      baseSha,
      additions: 1,
      deletions: 0,
      filesCount: opts.twoFiles ? 2 : 1,
      status: 'needs_review',
    }).returning();
    // The local copy has no PR head before the fetch, so the run's diff comes
    // from the stored patches.
    await db.insert(t.prFiles).values([
      { prId: pr!.id, path: 'src/config.ts', additions: 1, deletions: 0, patch: PATCH_CONFIG },
      ...(opts.twoFiles ? [{ prId: pr!.id, path: 'src/server.ts', additions: 1, deletions: 0, patch: PATCH_SERVER }] : []),
    ]);
    return { repo: repo!, pr: pr! };
  }

  async function createAgent(name: string, values: Partial<typeof t.agents.$inferInsert> = {}) {
    const [agent] = await pg.handle.db.insert(t.agents).values({
      workspaceId, name, provider: 'openai', model: 'gpt-4.1', systemPrompt: 'Review the change.',
      repoIntel: false, strategy: 'single-pass', ...values,
    }).returning();
    return agent!;
  }

  async function createSkill(name: string, values: Partial<typeof t.skills.$inferInsert> = {}) {
    const [skill] = await pg.handle.db.insert(t.skills).values({
      workspaceId, name, description: 'Context skill.', body: `Follow ${name}.`, type: 'rubric', source: 'manual', ...values,
    }).returning();
    return skill!;
  }

  function startApp(opts: { llm?: MockLLMProvider; config?: Partial<AppConfig> } = {}) {
    const llm = opts.llm ?? new MockLLMProvider('openai', { structured: REVIEW });
    const git = new SimpleGitClient(cloneDir);
    const fetchPullHead = vi.spyOn(git, 'fetchPullHead');
    const appPromise = buildApp({
      config: config(opts.config),
      db: pg.handle.db,
      overrides: {
        secrets: new MockSecretsProvider(),
        github: new MockGitHubClient(),
        embedder: new MockEmbedder(),
        git,
        llm: { openai: llm, anthropic: llm, openrouter: llm },
        tokenizer,
      },
    });
    return { appPromise, llm, git, fetchPullHead };
  }

  type App = Awaited<ReturnType<typeof buildApp>>;

  async function launch(app: App, prId: string, agentId: string): Promise<string> {
    const res = await app.inject({ method: 'POST', url: `/pulls/${prId}/review`, payload: { agentId } });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<{ runs: { run_id: string }[] }>().runs[0]!.run_id;
  }

  async function finishedTrace(app: App, runId: string): Promise<RunTrace> {
    await app.inject(`/runs/${runId}/events`);
    const res = await app.inject(`/runs/${runId}/trace`);
    expect(res.statusCode, res.body).toBe(200);
    return res.json<RunTrace>();
  }

  async function runStatus(runId: string) {
    const [row] = await pg.handle.db.select().from(t.agentRuns).where(eq(t.agentRuns.id, runId));
    return row?.status;
  }

  function userPrompts(llm: MockLLMProvider): string[] {
    return llm.calls
      .filter(({ method }) => method === 'completeStructured')
      .map(({ req }) => req as StructuredRequest<Review>)
      .flatMap((req) => req.messages.filter(({ role }) => role === 'user').map(({ content }) => content));
  }

  const records = (trace: RunTrace) =>
    trace.project_context?.documents.map(({ path, origin, status, version, tokens }) => ({ path, origin, status, version, tokens }));

  const attach = (repoId: string, ...paths: string[]) => paths.map((path) => ({ repo_id: repoId, path }));

  it('AC-22: snapshots direct, then enabled skill attachments by link order at launch, first position wins', async () => {
    const db = pg.handle.db;
    const { repo, pr } = await setupRepo();
    const agent = await createAgent('Context order', { contextAttachments: attach(repo.id, 'docs/a.md', 'docs/b.md') });
    // Link order, not insertion order, decides; an empty body still counts.
    const later = await createSkill('Later skill', { contextAttachments: attach(repo.id, 'specs/c.md', 'docs/new.md') });
    const earlier = await createSkill('Earlier skill', { body: '', contextAttachments: attach(repo.id, 'docs/new.md', 'docs/a.md') });
    const offLink = await createSkill('Off link', { contextAttachments: attach(repo.id, 'docs/d.md') });
    const offSkill = await createSkill('Off skill', { enabled: false, contextAttachments: attach(repo.id, 'docs/d.md') });
    await db.insert(t.agentSkills).values([
      { agentId: agent.id, skillId: later.id, order: 2 },
      { agentId: agent.id, skillId: earlier.id, order: 1 },
      { agentId: agent.id, skillId: offLink.id, order: 0, enabled: false },
      { agentId: agent.id, skillId: offSkill.id, order: 0 },
    ]);

    const { appPromise, git } = startApp();
    const app = await appPromise;
    let releaseDiff = () => {};
    const diffPaused = new Promise<void>((resolve) => { releaseDiff = resolve; });
    let diffEntered = () => {};
    const diffStarted = new Promise<void>((resolve) => { diffEntered = resolve; });
    const loadDiff = git.diff.bind(git);
    vi.spyOn(git, 'diff').mockImplementationOnce(async (...args) => {
      diffEntered();
      await diffPaused;
      return loadDiff(...args);
    });
    try {
      const runId = await launch(app, pr.id, agent.id);
      await diffStarted;
      // Edits made while the diff loads do not reach the launched run.
      await db.update(t.agents).set({ contextAttachments: attach(repo.id, 'docs/d.md') }).where(eq(t.agents.id, agent.id));
      await db.update(t.skills).set({ contextAttachments: [] }).where(eq(t.skills.id, earlier.id));
      await db.update(t.agentSkills).set({ enabled: false }).where(eq(t.agentSkills.skillId, later.id));
      releaseDiff();

      const trace = await finishedTrace(app, runId);
      expect(await runStatus(runId)).toBe('done');
      const earlierOrigin = { skill_id: earlier.id, skill_name: earlier.name };
      expect(records(trace)?.map(({ path, origin }) => ({ path, origin }))).toEqual([
        { path: 'docs/a.md', origin: 'agent' },
        { path: 'docs/b.md', origin: 'agent' },
        { path: 'docs/new.md', origin: earlierOrigin },
        { path: 'specs/c.md', origin: { skill_id: later.id, skill_name: later.name } },
      ]);
      expect(trace.specs_read).toEqual(['docs/a.md', 'docs/b.md', 'docs/new.md', 'specs/c.md']);
      expect(JSON.stringify(trace)).not.toContain('disabled D');
    } finally {
      releaseDiff();
      await app.close();
    }
  });

  it('AC-22: ignores malformed stored attachment entries at launch and keeps the valid ones', async () => {
    const db = pg.handle.db;
    const { repo, pr } = await setupRepo();
    // The column CHECK only guarantees a JSON array; a manual edit can store anything in it.
    const malformed = [null, 'docs/a.md', { path: 'docs/b.md' }, { repo_id: 7, path: 'docs/b.md' }, { repo_id: repo.id }];
    const agent = await createAgent('Malformed context', {
      contextAttachments: [...malformed, ...attach(repo.id, 'docs/a.md')] as never,
    });
    const skill = await createSkill('Malformed skill', {
      contextAttachments: [...malformed, ...attach(repo.id, 'specs/c.md')] as never,
    });
    await db.insert(t.agentSkills).values({ agentId: agent.id, skillId: skill.id, order: 0 });

    const { appPromise } = startApp();
    const app = await appPromise;
    try {
      const runId = await launch(app, pr.id, agent.id);
      const trace = await finishedTrace(app, runId);
      expect(records(trace)?.map(({ path, origin }) => ({ path, origin }))).toEqual([
        { path: 'docs/a.md', origin: 'agent' },
        { path: 'specs/c.md', origin: { skill_id: skill.id, skill_name: skill.name } },
      ]);
    } finally {
      await app.close();
    }
  });

  it('AC-23: never reads nor traces attachments of another repository', async () => {
    const db = pg.handle.db;
    const { repo, pr } = await setupRepo();
    const other = await setupRepo();
    const agent = await createAgent('Context other repo', {
      contextAttachments: [...attach(other.repo.id, 'docs/a.md'), ...attach(repo.id, 'docs/b.md')],
    });
    const skill = await createSkill('Other repo skill', { contextAttachments: attach(other.repo.id, 'specs/c.md') });
    await db.insert(t.agentSkills).values({ agentId: agent.id, skillId: skill.id, order: 0 });

    const { appPromise, llm } = startApp();
    const app = await appPromise;
    try {
      const trace = await finishedTrace(app, await launch(app, pr.id, agent.id));
      expect(records(trace)?.map(({ path, origin }) => ({ path, origin }))).toEqual([
        { path: 'docs/b.md', origin: 'agent' },
      ]);
      const [prompt] = userPrompts(llm);
      expect(prompt).toContain('<untrusted source="docs/b.md">');
      expect(prompt).not.toContain('source="docs/a.md"');
      expect(prompt).not.toContain('source="specs/c.md"');
    } finally {
      await app.close();
    }
  });

  it('AC-24: reads each document as it is in the PR head commit', async () => {
    const { repo, pr } = await setupRepo();
    const agent = await createAgent('Context head', { contextAttachments: attach(repo.id, 'docs/a.md', 'docs/new.md') });

    const { appPromise, llm, fetchPullHead } = startApp();
    const app = await appPromise;
    try {
      const trace = await finishedTrace(app, await launch(app, pr.id, agent.id));
      expect(records(trace)).toEqual([
        { path: 'docs/a.md', origin: 'agent', status: 'read', version: 'head', tokens: 'head A\n'.length },
        { path: 'docs/new.md', origin: 'agent', status: 'read', version: 'head', tokens: 'added by the PR\n'.length },
      ]);
      const [prompt] = userPrompts(llm);
      expect(prompt).toContain('head A');
      expect(prompt).not.toContain('base A');
      // The local copy lacked the head commit, so the run fetched it once.
      expect(fetchPullHead).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });

  it('AC-25: falls back to the working copy when the head commit is unavailable after fetching', async () => {
    const { repo, pr } = await setupRepo({ headSha: 'f'.repeat(40), number: 99 });
    const agent = await createAgent('Context working copy', {
      contextAttachments: attach(repo.id, 'docs/a.md', 'docs/deleted.md'),
    });

    const { appPromise, llm, fetchPullHead } = startApp();
    const app = await appPromise;
    try {
      const runId = await launch(app, pr.id, agent.id);
      const trace = await finishedTrace(app, runId);
      expect(await runStatus(runId)).toBe('done');
      expect(fetchPullHead).toHaveBeenCalledTimes(1);
      expect(records(trace)).toEqual([
        { path: 'docs/a.md', origin: 'agent', status: 'read', version: 'working_copy', tokens: 'base A\n'.length },
        { path: 'docs/deleted.md', origin: 'agent', status: 'read', version: 'working_copy', tokens: 'removed by the PR\n'.length },
      ]);
      expect(userPrompts(llm)[0]).toContain('base A');
    } finally {
      await app.close();
    }
  });

  it('AC-26: records a document absent at the head as missing and continues the run', async () => {
    const { repo, pr } = await setupRepo();
    const agent = await createAgent('Context missing', {
      contextAttachments: attach(repo.id, 'docs/nowhere.md', 'docs/deleted.md', 'docs/a.md'),
    });

    const { appPromise, llm } = startApp();
    const app = await appPromise;
    try {
      const runId = await launch(app, pr.id, agent.id);
      const trace = await finishedTrace(app, runId);
      expect(await runStatus(runId)).toBe('done');
      expect(records(trace)).toEqual([
        { path: 'docs/nowhere.md', origin: 'agent', status: 'missing', version: 'head', tokens: null },
        { path: 'docs/deleted.md', origin: 'agent', status: 'missing', version: 'head', tokens: null },
        { path: 'docs/a.md', origin: 'agent', status: 'read', version: 'head', tokens: 'head A\n'.length },
      ]);
      expect(trace.specs_read).toEqual(['docs/a.md']);
      expect(userPrompts(llm)[0]).not.toContain('removed by the PR');
    } finally {
      await app.close();
    }
  });

  it('AC-27: records empty, invalid UTF-8 and oversized documents as unreadable and continues the run', async () => {
    const { repo, pr } = await setupRepo();
    const agent = await createAgent('Context unreadable', {
      contextAttachments: attach(repo.id, 'docs/empty.md', 'docs/latin1.md', 'docs/big.md', 'docs/a.md'),
    });

    const { appPromise } = startApp();
    const app = await appPromise;
    try {
      const runId = await launch(app, pr.id, agent.id);
      const trace = await finishedTrace(app, runId);
      expect(await runStatus(runId)).toBe('done');
      expect(records(trace)).toEqual([
        { path: 'docs/empty.md', origin: 'agent', status: 'unreadable', version: 'head', tokens: null },
        { path: 'docs/latin1.md', origin: 'agent', status: 'unreadable', version: 'head', tokens: null },
        { path: 'docs/big.md', origin: 'agent', status: 'unreadable', version: 'head', tokens: null },
        { path: 'docs/a.md', origin: 'agent', status: 'read', version: 'head', tokens: 'head A\n'.length },
      ]);
      expect(trace.specs_read).toEqual(['docs/a.md']);
    } finally {
      await app.close();
    }
  });

  it('AC-29: applies the default 16,000-token limit and an overridden per-run limit', async () => {
    const { repo, pr } = await setupRepo();
    const agent = await createAgent('Context limit', {
      contextAttachments: attach(repo.id, 'docs/a.md', 'docs/new.md', 'specs/c.md'),
    });

    const defaults = startApp();
    const defaultApp = await defaults.appPromise;
    try {
      const trace = await finishedTrace(defaultApp, await launch(defaultApp, pr.id, agent.id));
      expect(trace.project_context?.limit_tokens).toBe(16000);
      expect(records(trace)?.map(({ status }) => status)).toEqual(['read', 'read', 'read']);
    } finally {
      await defaultApp.close();
    }

    // 'head A\n' (7) fits, 'added by the PR\n' (16) would exceed 10, 'C\n' (2) still fits.
    const limited = startApp({ config: { projectContextMaxTokens: 10 } });
    const limitedApp = await limited.appPromise;
    try {
      const trace = await finishedTrace(limitedApp, await launch(limitedApp, pr.id, agent.id));
      expect(trace.project_context).toMatchObject({ limit_tokens: 10, total_tokens: 9 });
      expect(records(trace)?.map(({ path, status }) => ({ path, status }))).toEqual([
        { path: 'docs/a.md', status: 'read' },
        { path: 'docs/new.md', status: 'over_limit' },
        { path: 'specs/c.md', status: 'read' },
      ]);
      expect(trace.specs_read).toEqual(['docs/a.md', 'specs/c.md']);
      // The diff now comes from the fetched head and shows docs/new.md, so check the block only.
      expect(trace.prompt_assembly.specs).not.toContain('added by the PR');
      expect(userPrompts(limited.llm)[0]).toContain(trace.prompt_assembly.specs);
    } finally {
      await limitedApp.close();
    }
  });

  it('AC-32: makes no model call for documents; each chunk carries the same block', async () => {
    const { repo, pr } = await setupRepo({ twoFiles: true });
    const agent = await createAgent('Context map-reduce', {
      strategy: 'map-reduce',
      contextAttachments: attach(repo.id, 'docs/a.md', 'specs/c.md'),
    });

    const { appPromise, llm } = startApp();
    const app = await appPromise;
    try {
      const trace = await finishedTrace(app, await launch(app, pr.id, agent.id));
      expect(trace.tool_calls).toHaveLength(2);
      expect(llm.calls.map(({ method }) => method)).toEqual(['completeStructured', 'completeStructured']);
      const prompts = userPrompts(llm);
      expect(prompts).toHaveLength(2);
      for (const prompt of prompts) expect(prompt).toContain(trace.prompt_assembly.specs);
      expect(trace.prompt_assembly.specs).toContain(PROJECT_CONTEXT_HEADING);
    } finally {
      await app.close();
    }
  });

  it('AC-33: logs one summary line and one line per skipped document; nothing without attachments', async () => {
    const { repo, pr } = await setupRepo();
    const agent = await createAgent('Context log', {
      contextAttachments: attach(repo.id, 'docs/a.md', 'docs/nowhere.md', 'docs/empty.md', 'specs/c.md'),
    });
    const bare = await createAgent('Context none');

    const { appPromise, llm } = startApp();
    const app = await appPromise;
    try {
      const trace = await finishedTrace(app, await launch(app, pr.id, agent.id));
      expect(trace.log.map(({ msg }) => msg).filter((msg) => msg.startsWith('Project context:'))).toEqual([
        'Project context: 2 document(s) included (9 tokens)',
        'Project context: skipped docs/nowhere.md (missing)',
        'Project context: skipped docs/empty.md (unreadable)',
      ]);

      const bareTrace = await finishedTrace(app, await launch(app, pr.id, bare.id));
      expect(bareTrace.log.some(({ msg }) => msg.startsWith('Project context:'))).toBe(false);
      expect(bareTrace.project_context).toBeUndefined();
      expect(bareTrace.specs_read).toEqual([]);
      expect(bareTrace.prompt_assembly.specs).toBeNull();
      expect(userPrompts(llm)[1]).not.toContain(PROJECT_CONTEXT_HEADING);
    } finally {
      await app.close();
    }
  });

  describe('AC-34: trace of a run that read attached documents', () => {
    const expectTraceBlock = (trace: RunTrace, prompt: string | undefined) => {
      const sent = [
        { path: 'docs/a.md', text: 'head A\n' },
        { path: 'specs/c.md', text: 'C\n' },
      ];
      const segments = projectContextSegments(sent);
      const block = `${PROJECT_CONTEXT_HEADING}\n${PROJECT_CONTEXT_PREAMBLE}\n\n${segments.join('\n\n')}`;
      expect(trace.specs_read).toEqual(['docs/a.md', 'specs/c.md']);
      expect(trace.project_context).toEqual({
        limit_tokens: 16000,
        total_tokens: 9,
        documents: [
          { path: 'docs/a.md', origin: 'agent', status: 'read', version: 'head', tokens: 7, text: segments[0] },
          { path: 'docs/nowhere.md', origin: 'agent', status: 'missing', version: 'head', tokens: null, text: null },
          { path: 'specs/c.md', origin: 'agent', status: 'read', version: 'head', tokens: 2, text: segments[1] },
        ],
      });
      expect(trace.prompt_assembly.specs).toBe(block);
      expect(prompt).toContain(`\n\n${block}\n\n## Diff to review`);
    };

    it('saves specs read, per-document records and the exact block on success', async () => {
      const { repo, pr } = await setupRepo();
      const agent = await createAgent('Context trace', {
        contextAttachments: attach(repo.id, 'docs/a.md', 'docs/nowhere.md', 'specs/c.md'),
      });
      const { appPromise, llm } = startApp();
      const app = await appPromise;
      try {
        const runId = await launch(app, pr.id, agent.id);
        const trace = await finishedTrace(app, runId);
        expect(await runStatus(runId)).toBe('done');
        expectTraceBlock(trace, userPrompts(llm)[0]);
      } finally {
        await app.close();
      }
    });

    it('saves the same fields when the provider fails after the prompt was assembled', async () => {
      const { repo, pr } = await setupRepo();
      const agent = await createAgent('Context trace failure', {
        contextAttachments: attach(repo.id, 'docs/a.md', 'docs/nowhere.md', 'specs/c.md'),
      });
      const llm = new MockLLMProvider('openai', { structured: REVIEW });
      const complete = llm.completeStructured.bind(llm);
      llm.completeStructured = async (request) => {
        await complete(request);
        throw new Error('provider down');
      };
      const { appPromise } = startApp({ llm });
      const app = await appPromise;
      try {
        const runId = await launch(app, pr.id, agent.id);
        const trace = await finishedTrace(app, runId);
        expect(await runStatus(runId)).toBe('failed');
        expectTraceBlock(trace, userPrompts(llm)[0]);
      } finally {
        await app.close();
      }
    });
  });
});
