import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrBriefState, type PrBrief } from '@devdigest/shared';
import type { GitClient, GitHubClient, LLMProvider, StructuredRequest, StructuredResult } from '@devdigest/shared/adapters';
import { buildApp } from '../src/app.js';
import { SimpleGitClient } from '../src/adapters/git/simple-git.js';
import { MockSecretsProvider } from '../src/adapters/mocks.js';
import * as t from '../src/db/schema.js';
import { seed } from '../src/db/seed.js';
import type { BriefDraft } from '../src/modules/brief/application/ports.js';
import type { BlastResult, IndexState, RepoIntel } from '../src/modules/repo-intel/types.js';
import { loadConfig } from '../src/platform/config.js';
import { TimeoutError } from '../src/platform/resilience.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';

/**
 * T6 end to end: `GET` and `POST /pulls/:id/brief` through `buildApp` over
 * real Postgres, with a counting LLM, a counting GitHub stub, a counting Git
 * client, and a stub repo-intel facade. No real provider is ever called.
 */

const suite = (await dockerAvailable()) ? describe : describe.skip;

const HEAD = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const UNKNOWN_PR = '00000000-0000-4000-8000-000000000000';

const DRAFT: BriefDraft = {
  summary: 'Adds a retry around payment calls.',
  risks: [
    {
      kind: 'behavior',
      title: 'Retries can double charge',
      explanation: 'A retried call may run twice.',
      severity: 'high',
      file_refs: ['src/pay.ts', 'src/not-in-pr.ts'],
    },
  ],
  review_focus: [
    { file: 'src/pay.ts', line: 12, reason: 'The retry loop.' },
    { file: 'src/not-in-pr.ts', line: 3, reason: 'Not a changed file.' },
  ],
};

const BLAST: BlastResult = {
  changedSymbols: [{ file: 'src/pay.ts', name: 'pay', kind: 'function' }],
  callers: [{ file: 'src/routes/checkout.ts', symbol: 'checkout', viaSymbol: 'pay', line: 23, rank: 0.5 }],
  impactedEndpoints: [],
  factsByFile: { 'src/routes/checkout.ts': { endpoints: [], crons: [] } },
  degraded: false,
};

type Answer = (req: StructuredRequest<unknown>) => Promise<Partial<StructuredResult<unknown>>>;

/** A counting LLM stub; `answer` decides each call's result or failure. */
class CountingLlm implements LLMProvider {
  readonly id = 'openai' as const;
  requests: StructuredRequest<unknown>[] = [];
  answer: Answer = async () => ({});
  listModels = async () => [];
  embed = async () => [];
  complete = async (): Promise<never> => {
    throw new Error('complete is not used by the brief');
  };
  async completeStructured<T>(req: StructuredRequest<T>): Promise<StructuredResult<T>> {
    this.requests.push(req as StructuredRequest<unknown>);
    const partial = await this.answer(req as StructuredRequest<unknown>);
    return {
      data: DRAFT,
      model: req.model,
      tokensIn: 3200,
      tokensOut: 450,
      costUsd: 0.012,
      raw: '{}',
      attempts: 1,
      ...partial,
    } as StructuredResult<T>;
  }
  briefCalls() {
    return this.requests.filter((req) => req.schemaName === 'PrBriefDraft').length;
  }
}

/** Counts every call on an object's methods. */
function counted<T extends object>(target: T): { client: T; calls: string[] } {
  const calls: string[] = [];
  const client = new Proxy(target, {
    get(obj, key, receiver) {
      const value = Reflect.get(obj, key, receiver);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        calls.push(String(key));
        return (value as (...a: unknown[]) => unknown).apply(obj, args);
      };
    },
  });
  return { client, calls };
}

suite('PR brief routes', () => {
  let pg: PgFixture;
  let app: FastifyInstance;
  let cloneDir: string;
  let workspaceId: string;
  let repoId: string;
  let prId: string;
  let foreignPrId: string;
  let number = 100;
  const llm = new CountingLlm();
  const githubCalls: string[] = [];
  const intelCalls: string[] = [];
  let git: { client: GitClient; calls: string[] };

  const github = {
    async getIssue(_repo: unknown, n: number) {
      githubCalls.push('getIssue');
      return { number: n, title: 'Payments fail on timeouts', body: 'Retry them.', state: 'open' };
    },
    async getPullRequest() {
      githubCalls.push('getPullRequest');
      throw new Error('GitHub is offline in this test');
    },
  } as unknown as GitHubClient;

  const repoIntel = {
    async getIndexState(id: string): Promise<IndexState> {
      intelCalls.push('getIndexState');
      return {
        repoId: id,
        status: 'full',
        filesIndexed: 2,
        filesSkipped: 0,
        durationMs: 1,
        lastIndexedSha: HEAD,
        indexerVersion: 1,
        updatedAt: new Date('2026-12-01T00:00:00Z'),
      };
    },
    async getBlastRadius() {
      intelCalls.push('getBlastRadius');
      return BLAST;
    },
  } as unknown as RepoIntel;

  const build = (env: Record<string, string> = {}, { ownPool = false } = {}) =>
    buildApp({
      config: loadConfig({
        ...process.env,
        NODE_ENV: 'test',
        REPO_INTEL_ENABLED: 'true',
        DEVDIGEST_CLONE_DIR: cloneDir,
        ...(ownPool ? { DATABASE_URL: pg.url } : {}),
        ...env,
      } as NodeJS.ProcessEnv),
      ...(ownPool ? {} : { db: pg.handle.db }),
      overrides: { secrets: new MockSecretsProvider(), github, git: git.client, repoIntel, llm: { openai: llm } },
    });

  const briefUrl = (id: string) => `/pulls/${id}/brief`;
  const readState = async (target: FastifyInstance, id = prId) => {
    const res = await target.inject({ method: 'GET', url: briefUrl(id) });
    expect(res.statusCode, res.body).toBe(200);
    return PrBriefState.parse(res.json());
  };
  const generate = (target: FastifyInstance, id = prId) => target.inject({ method: 'POST', url: briefUrl(id) });
  const setModel = async (provider: string, model: string) => {
    const res = await app.inject({
      method: 'PUT',
      url: '/settings',
      payload: { feature_models: { risk_brief: { provider, model } } },
    });
    expect(res.statusCode, res.body).toBe(200);
  };
  const clearModel = async () => {
    await pg.handle.db.delete(t.settings).where(eq(t.settings.workspaceId, workspaceId));
  };
  const insertPull = async (values: Partial<typeof t.pullRequests.$inferInsert> = {}) => {
    const [pr] = await pg.handle.db
      .insert(t.pullRequests)
      .values({
        workspaceId,
        repoId,
        number: ++number,
        title: 'Retry payment calls',
        body: 'Adds a retry.',
        author: 'dev',
        branch: 'feature/retry',
        base: 'main',
        headSha: HEAD,
        baseSha: BASE,
        detailHeadSha: HEAD,
        detailBaseSha: BASE,
        linkedIssueNumber: 41,
        ...values,
      })
      .returning();
    await pg.handle.db.insert(t.prFiles).values([
      { prId: pr!.id, path: 'src/pay.ts', additions: 6, deletions: 1, patch: '@@ -10,2 +10,6 @@\n+retry()' },
      { prId: pr!.id, path: 'test/pay.test.ts', additions: 3, deletions: 0, patch: '@@ -0,0 +1,3 @@\n+it()' },
    ]);
    return pr!.id;
  };
  const briefRows = async (ids: string[]) =>
    pg.handle.db.select().from(t.prBrief).where(inArray(t.prBrief.prId, ids));

  beforeAll(async () => {
    pg = await startPg();
    cloneDir = await mkdtemp(join(tmpdir(), 'brief-it-'));
    git = counted<GitClient>(new SimpleGitClient(cloneDir));
    const db = pg.handle.db;
    ({ workspaceId } = await seed(db));
    const [repo] = await db
      .insert(t.repos)
      .values({ workspaceId, owner: 'fixture', name: 'payments', fullName: 'fixture/payments' })
      .returning();
    repoId = repo!.id;
    prId = await insertPull();
    // An attached document of the repository; the repository has no local copy (AC-25, D8).
    await db.insert(t.agents).values({
      workspaceId,
      name: 'Brief docs agent',
      provider: 'openai',
      model: 'gpt-4o-mini',
      systemPrompt: 'Review.',
      contextAttachments: [{ repo_id: repoId.toUpperCase(), path: 'docs/guide.md' }],
    });
    // Intent stored for the pull request (no fingerprint: an older row, still served).
    await db.insert(t.prIntent).values({
      prId,
      intent: 'Retry payment calls on timeouts.',
      inScope: ['retry'],
      outOfScope: ['refunds'],
      status: 'ready',
      riskAreas: [],
      headSha: HEAD,
      baseSha: BASE,
      generatedAt: new Date('2026-12-01T00:00:00Z'),
    });

    const [other] = await db.insert(t.workspaces).values({ name: 'brief-foreign' }).returning();
    const [foreignRepo] = await db
      .insert(t.repos)
      .values({ workspaceId: other!.id, owner: 'fixture', name: 'foreign', fullName: 'fixture/foreign' })
      .returning();
    const [foreign] = await db
      .insert(t.pullRequests)
      .values({
        workspaceId: other!.id,
        repoId: foreignRepo!.id,
        number: 1,
        title: 'Foreign',
        author: 'dev',
        branch: 'x',
        base: 'main',
        headSha: HEAD,
        baseSha: BASE,
      })
      .returning();
    foreignPrId = foreign!.id;

    app = await build();
  });

  afterAll(async () => {
    await app?.close();
    await pg?.stop();
    if (cloneDir) await rm(cloneDir, { recursive: true, force: true });
  });

  it('reads no brief before a generation and makes no call (AC-12, AC-15)', async () => {
    for (let read = 0; read < 2; read += 1) {
      expect(await readState(app)).toEqual({ brief: null, out_of_date: false, generating: false });
    }
    expect(llm.requests).toHaveLength(0);
    expect(githubCalls).toEqual([]);
    expect(git.calls).toEqual([]);
    expect(intelCalls).toEqual([]);
  });

  it('answers 404 for an unknown or foreign pull request on both routes with no call (AC-22)', async () => {
    for (const id of [UNKNOWN_PR, foreignPrId]) {
      const read = await app.inject({ method: 'GET', url: briefUrl(id) });
      expect(read.statusCode).toBe(404);
      expect(read.json()).toMatchObject({ error: { code: 'not_found' } });
      const post = await generate(app, id);
      expect(post.statusCode).toBe(404);
      expect(post.json()).toMatchObject({ error: { code: 'not_found' } });
    }
    expect(llm.requests).toHaveLength(0);
  });

  it('generates with the default risk_brief model and one call, stores and returns the brief (AC-11, AC-16, AC-17, AC-25, AC-28)', async () => {
    const info = vi.spyOn(app.log, 'info');
    const before = Date.now();
    try {
      const res = await generate(app);
      expect(res.statusCode, res.body).toBe(200);
      const state = PrBriefState.parse(res.json());

      expect(llm.requests).toHaveLength(1);
      expect(llm.requests[0]).toMatchObject({
        model: 'gpt-4.1',
        schemaName: 'PrBriefDraft',
        temperature: 0,
        maxRetries: 0,
      });
      expect(state.out_of_date).toBe(false);
      expect(state.generating).toBe(false);
      const brief = state.brief!;
      expect(brief).toMatchObject({
        summary: DRAFT.summary,
        head_sha: HEAD,
        model: 'gpt-4.1',
        tokens_in: 3200,
        tokens_out: 450,
        cost_usd: 0.012,
        intent: { intent: 'Retry payment calls on timeouts.', in_scope: ['retry'], out_of_scope: ['refunds'] },
        history: { history: [] },
      });
      const generatedAt = Date.parse(brief.generated_at);
      expect(generatedAt).toBeGreaterThanOrEqual(before - 1000);
      expect(generatedAt).toBeLessThanOrEqual(Date.now() + 1000);
      // Output checks: unknown files are dropped (AC-31, AC-32).
      expect(brief.risks.risks).toEqual([{ ...DRAFT.risks[0], file_refs: ['src/pay.ts'] }]);
      expect(brief.review_focus).toEqual([{ file: 'src/pay.ts', line: 12, reason: 'The retry loop.' }]);
      expect(brief.blast?.summary).toBeTruthy();
      expect(brief.inputs.used.map((u) => u.input)).toEqual(
        expect.arrayContaining(['intent', 'diff_stats', 'blast_radius', 'description', 'linked_issue']),
      );
      expect(brief.inputs.missing).toEqual(
        expect.arrayContaining([
          { input: 'findings', reason: 'none' },
          { input: 'document:docs/guide.md', reason: 'unavailable' },
        ]),
      );
      expect(githubCalls).toEqual(['getIssue']);

      // The stored row is the served brief.
      const [row] = await briefRows([prId]);
      expect(row?.json).toEqual(brief);

      // One log line with the call's fields, no prompt text (AC-17, D11).
      const lines = info.mock.calls.filter(([, message]) => message === 'pr brief generated');
      expect(lines).toHaveLength(1);
      expect(lines[0]![0]).toMatchObject({
        prId,
        model: 'gpt-4.1',
        tokens_in: 3200,
        tokens_out: 450,
        cost_usd: 0.012,
        counted_input_tokens: expect.any(Number),
        inputs_used: expect.arrayContaining(['intent', 'description']),
        inputs_missing: expect.arrayContaining(['findings:none']),
        durationMs: expect.any(Number),
      });
    } finally {
      info.mockRestore();
    }
  });

  it('serves the stored brief on reload with no model, GitHub, Git, or index call (AC-12)', async () => {
    const stored = (await briefRows([prId]))[0]!.json as PrBrief;
    const calls = { llm: llm.requests.length, github: githubCalls.length, git: git.calls.length, intel: intelCalls.length };
    const state = await readState(app);
    expect(state).toEqual({ brief: stored, out_of_date: false, generating: false });
    expect({ llm: llm.requests.length, github: githubCalls.length, git: git.calls.length, intel: intelCalls.length }).toEqual(calls);
  });

  it('marks the brief out of date once the pull request head moves (AC-13)', async () => {
    const db = pg.handle.db;
    await db.update(t.pullRequests).set({ headSha: 'c'.repeat(40) }).where(eq(t.pullRequests.id, prId));
    try {
      const state = await readState(app);
      expect(state.out_of_date).toBe(true);
      expect(state.brief?.head_sha).toBe(HEAD);
    } finally {
      await db.update(t.pullRequests).set({ headSha: HEAD }).where(eq(t.pullRequests.id, prId));
    }
  });

  it('uses the risk_brief model from Settings and stores a null cost (AC-11, AC-16)', async () => {
    await setModel('openai', 'fixture-model');
    llm.answer = async () => ({ costUsd: null });
    const before = llm.requests.length;
    try {
      const res = await generate(app);
      expect(res.statusCode, res.body).toBe(200);
      expect(llm.requests.length - before).toBe(1);
      expect(llm.requests.at(-1)?.model).toBe('fixture-model');
      const brief = PrBriefState.parse(res.json()).brief!;
      expect(brief.model).toBe('fixture-model');
      expect(brief.cost_usd).toBeNull();
      expect((await readState(app)).brief).toEqual(brief);
    } finally {
      llm.answer = async () => ({});
      await clearModel();
    }
  });

  it('answers 409 already_generating to a second request while one runs, with one call (AC-18)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const before = llm.requests.length;
    llm.answer = async () => {
      await gate;
      return {};
    };
    try {
      const first = generate(app);
      for (let attempt = 0; attempt < 200 && llm.requests.length === before; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(llm.requests.length - before).toBe(1);
      expect((await readState(app)).generating).toBe(true);
      const second = await generate(app);
      expect(second.statusCode).toBe(409);
      expect(second.json()).toMatchObject({ error: { code: 'already_generating' } });
      release();
      expect((await first).statusCode).toBe(200);
      expect(llm.requests.length - before).toBe(1);
      expect((await readState(app)).generating).toBe(false);
    } finally {
      release();
      llm.answer = async () => ({});
    }
  });

  it('answers missing_api_key with no call and keeps the stored brief (AC-20)', async () => {
    const previous = (await readState(app)).brief;
    const before = llm.requests.length;
    await setModel('anthropic', 'claude-fixture');
    try {
      const res = await generate(app);
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({
        error: { code: 'missing_api_key', message: expect.stringContaining('Settings') },
      });
      expect(llm.requests.length).toBe(before);
      expect((await readState(app)).brief).toEqual(previous);
    } finally {
      await clearModel();
    }
  });

  it.each([
    ['provider_error', 502, () => new Error('upstream returned 502 with secret details')],
    ['invalid_output', 502, () => new Error('OpenAI structured output failed schema validation after 1 attempt')],
    ['timeout', 504, () => new TimeoutError(90_000)],
  ] as const)('answers %s with status %i and keeps the stored brief (AC-21)', async (code, status, error) => {
    const previous = (await readState(app)).brief;
    expect(previous).not.toBeNull();
    const before = llm.requests.length;
    llm.answer = async () => {
      throw error();
    };
    try {
      const res = await generate(app);
      expect(res.statusCode).toBe(status);
      const body = res.json() as { error: { code: string; message: string } };
      expect(body.error.code).toBe(code);
      expect(body.error.message).not.toContain('secret details');
      expect(llm.requests.length - before).toBe(1);
      expect((await readState(app)).brief).toEqual(previous);
    } finally {
      llm.answer = async () => ({});
    }
  });

  it('never creates a brief from reading it, opening the pull request, or starting a review (AC-15)', async () => {
    const other = await insertPull();
    const before = llm.briefCalls();
    expect((await readState(app, other)).brief).toBeNull();
    expect((await app.inject({ method: 'GET', url: `/pulls/${other}` })).statusCode).toBe(200);
    const review = await app.inject({ method: 'POST', url: `/pulls/${other}/review`, payload: { all: true } });
    expect(review.statusCode, review.body).toBe(200);
    const runIds = (review.json() as { runs: { run_id: string }[] }).runs.map((run) => run.run_id);
    expect(runIds.length).toBeGreaterThan(0);
    // Review runs execute in the background: wait until each one has finished.
    for (let attempt = 0; attempt < 500; attempt += 1) {
      const rows = await pg.handle.db.select().from(t.agentRuns).where(inArray(t.agentRuns.id, runIds));
      if (rows.length === runIds.length && rows.every((row) => row.status !== 'running')) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await app.container.jobs.onIdle();
    expect(await briefRows([other])).toEqual([]);
    expect(llm.briefCalls()).toBe(before);
  });

  it('rejects the eleventh generate request within a minute with 429 and no call (AC-19)', async () => {
    const limited = await build({ NODE_ENV: 'production', LOG_LEVEL: 'silent' });
    const before = llm.briefCalls();
    try {
      const codes: number[] = [];
      for (let request = 0; request < 11; request += 1) {
        codes.push((await generate(limited, UNKNOWN_PR)).statusCode);
      }
      expect(codes).toEqual([...Array(10).fill(404), 429]);
    } finally {
      await limited.close();
    }
    expect(llm.briefCalls()).toBe(before);
  });

  it('finishes a generation in flight before closing the database pool that the app owns', async () => {
    const closing = await build({}, { ownPool: true });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    llm.answer = async () => {
      await gate;
      return { tokensIn: 7777 };
    };
    const before = llm.briefCalls();
    try {
      const pending = generate(closing);
      for (let attempt = 0; attempt < 200 && llm.briefCalls() === before; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(llm.briefCalls()).toBe(before + 1);
      setTimeout(release, 100);
      await closing.close();
      await pending.catch(() => undefined);
      const [row] = await briefRows([prId]);
      expect((row?.json as PrBrief).tokens_in).toBe(7777);
    } finally {
      release();
      llm.answer = async () => ({});
    }
  });
});
