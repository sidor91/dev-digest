import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { PullIntent, RunEvent, RunTrace, StructuredRequest } from '@devdigest/shared';
import { buildApp } from '../src/app.js';
import { MockGitClient, MockGitHubClient, MockLLMProvider, MockSecretsProvider } from '../src/adapters/mocks.js';
import * as t from '../src/db/schema.js';
import { seed } from '../src/db/seed.js';
import { loadConfig } from '../src/platform/config.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';
import { waitForPrRuns } from './helpers/runs.js';
import type { Classification } from '../src/modules/reviews/application/prepare-intent.js';

const suite = await dockerAvailable() ? describe : describe.skip;
const HEAD = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const NEW_HEAD = 'c'.repeat(40);
const NEW_BASE = 'd'.repeat(40);
const DIFF_MARKER = 'test-diff-text-do-not-log';
const SECRET_MARKER = 'test-secret-value-do-not-log';
const SOURCE_MARKER = 'test-source-text-do-not-log';
const DIFF = `diff --git a/service.ts b/service.ts
--- a/service.ts
+++ b/service.ts
@@ -1 +1,2 @@
 export const active = true;
+export const retry = 2;`;
const classified: Classification = {
  assessment: 'sufficient', summary: 'Restore the retry setting after restart.',
  in_scope: ['Restore retries'], out_of_scope: [],
  confidence: 'high', reason: null, source_ids: [], conflict: false,
};

function openGate() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

function parseRunEvents(payload: string): RunEvent[] {
  return payload.split('\n').slice(0, -1).filter((line) => line.startsWith('data:'))
    .map((line) => JSON.parse(line.slice('data:'.length)) as RunEvent);
}

async function waitForLiveModelCall(response: Response) {
  expect(response.status).toBe(200);
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let payload = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw new Error('The Intent stream closed before reporting its model call');
      payload += decoder.decode(value, { stream: true });
      const call = parseRunEvents(payload).find(({ kind, data }) => kind === 'tool' && data != null);
      if (call) return { call, payload, reader };
    }
  } catch (error) {
    await reader.cancel();
    throw error;
  }
}

suite('PR Intent launch and local read', () => {
  let pg: PgFixture;
  let workspaceId: string;
  let repoId: string;
  let prId: string;

  beforeAll(async () => {
    pg = await startPg();
    const db = pg.handle.db;
    await seed(db);
    const [workspace] = await db.select().from(t.workspaces);
    workspaceId = workspace!.id;
    await db.update(t.agents).set({ enabled: false }).where(eq(t.agents.workspaceId, workspaceId));
    await db.insert(t.agents).values(['Design', 'Correctness'].map((name) => ({
      workspaceId, name, provider: 'openai' as const, model: 'gpt-4.1', systemPrompt: 'Review code changes.',
    })));
    const [repo] = await db.insert(t.repos)
      .values({ workspaceId, owner: 'example', name: 'intent', fullName: 'example/intent' }).returning();
    repoId = repo!.id;
    const [pr] = await db.insert(t.pullRequests).values({
      workspaceId, repoId, number: 8, author: 'octocat', title: 'Restore retry settings',
      body: 'Retry settings are lost on restart. Read the saved retry settings before startup.',
      branch: 'fix/retries', base: 'main', headSha: HEAD, baseSha: BASE, filesCount: 1,
    }).returning();
    prId = pr!.id;
  });

  afterAll(async () => { await pg?.stop(); });

  const createApp = (classifier: MockLLMProvider, github = new MockGitHubClient(), git = new MockGitClient({ diff: DIFF }), reviewSummary = 'No findings') => {
    const reviewer = new MockLLMProvider('openai', { structured: {
      verdict: 'approve', summary: reviewSummary, score: 100, findings: [],
    } });
    const app = buildApp({
      config: loadConfig({ ...process.env, NODE_ENV: 'test' }),
      db: pg.handle.db, overrides: { git, github, secrets: new MockSecretsProvider(), llm: { openai: reviewer, openrouter: classifier } },
    });
    return { app, reviewer };
  };

  async function insertLegacyPull(number: number) {
    const db = pg.handle.db;
    const [pull] = await db.insert(t.pullRequests).values({
      workspaceId, repoId, number, author: 'octocat', title: 'Previous PR title', body: 'Previous description',
      branch: 'fix/retries', base: 'main', headSha: HEAD, filesCount: 1,
    }).returning();
    await db.insert(t.prFiles).values({ prId: pull!.id, path: 'old.ts', patch: '@@ -1 +1 @@\n-old\n+new' });
    await db.insert(t.prCommits).values({ prId: pull!.id, sha: HEAD, message: 'Previous commit', author: 'octocat' });
    return pull!;
  }

  it.each([
    { number: 21, headSha: NEW_HEAD, changed: 'head and base' },
    { number: 28, headSha: HEAD, changed: 'base only' },
  ])('polls complete PR metadata and rejects legacy details when $changed changes', async ({ number, headSha }) => {
    const pull = await insertLegacyPull(number);
    const github = new MockGitHubClient();
    vi.spyOn(github, 'listPullRequests').mockResolvedValue([{
      number: pull.number, head_sha: headSha, base_sha: NEW_BASE, title: 'Latest plan', body: 'Latest description',
      author: pull.author, branch: pull.branch, base: pull.base, status: 'open', additions: 0, deletions: 0, files_count: 0,
    }]);
    vi.spyOn(github, 'getPullRequest').mockRejectedValue(new Error('GitHub detail unavailable'));
    const git = new MockGitClient({ diff: DIFF });
    const loadDiff = vi.spyOn(git, 'diff');
    const hasClone = headSha === HEAD;
    if (!hasClone) loadDiff.mockRejectedValue(new Error('No clone'));
    const classifier = new MockLLMProvider('openai', { structured: classified });
    const { app, reviewer } = createApp(classifier, github, git);
    const api = await app;
    try {
      expect((await api.inject({ method: 'POST', url: `/repos/${repoId}/poll` })).statusCode).toBe(200);
      expect((await api.inject(`/pulls/${pull.id}`)).json()).toMatchObject({
        title: 'Latest plan', body: 'Latest description', head_sha: headSha, base_sha: NEW_BASE, files: [], commits: [],
      });
      if (hasClone) {
        expect((await api.inject({ method: 'POST', url: `/pulls/${pull.id}/intent` })).statusCode).toBe(200);
      }
      expect((await api.inject({ method: 'POST', url: `/pulls/${pull.id}/review`, payload: { all: true } })).statusCode).toBe(200);
      const finished = await waitForPrRuns(pg.handle.db, pull.id, { expected: 2 });
      expect(loadDiff).toHaveBeenCalledWith(expect.anything(), NEW_BASE, headSha);
      if (hasClone) {
        expect(finished.map(({ status }) => status)).toEqual(['done', 'done']);
        const request = classifier.calls.find(({ method }) => method === 'completeStructured')?.req as StructuredRequest<unknown>;
        expect(request.messages[1]?.content).toContain('Latest description');
        expect(request.messages[1]?.content).not.toContain('Previous commit');
      } else {
        expect(finished.map(({ status }) => status)).toEqual(['failed', 'failed']);
        expect(classifier.calls).toHaveLength(0);
        expect(reviewer.calls).toHaveLength(0);
      }
    } finally {
      await api.close();
    }
  });

  it('rejects a late PR detail observation with the same GitHub update timestamp', async () => {
    const pull = await insertLegacyPull(22);
    const entered = openGate();
    const release = openGate();
    const github = new MockGitHubClient({ detail: { updated_at: '2026-11-29T09:00:00Z' } });
    const current = await github.getPullRequest({ owner: 'example', name: 'intent' }, pull.number);
    vi.spyOn(github, 'getPullRequest').mockImplementationOnce(async () => {
      entered.release();
      await release.promise;
      return { ...current, head_sha: HEAD, base_sha: BASE, body: 'Older metadata', files: [] };
    }).mockResolvedValue({ ...current, head_sha: NEW_HEAD, base_sha: NEW_BASE, body: 'Latest metadata' });
    const api = await createApp(new MockLLMProvider(), github).app;
    const older = Promise.resolve(api.inject(`/pulls/${pull.id}`));
    try {
      await entered.promise;
      expect((await api.inject(`/pulls/${pull.id}`)).json()).toMatchObject({ head_sha: NEW_HEAD, body: 'Latest metadata' });
      release.release();
      expect((await older).json()).toMatchObject({ head_sha: NEW_HEAD, body: 'Latest metadata', files: current.files });
    } finally {
      release.release();
      await older;
      await api.close();
    }
  });

  it('attaches matching detail from a slow launch without replacing newer polled metadata', async () => {
    const pull = await insertLegacyPull(27);
    const db = pg.handle.db;
    await db.update(t.pullRequests).set({ headSha: NEW_HEAD, baseSha: NEW_BASE, detailHeadSha: HEAD, detailBaseSha: BASE })
      .where(eq(t.pullRequests.id, pull.id));
    const entered = openGate();
    const release = openGate();
    const github = new MockGitHubClient({ detail: {
      number: pull.number, head_sha: NEW_HEAD, base_sha: NEW_BASE, body: 'Old explanatory text',
      files: [{ path: 'service.ts', additions: 1, deletions: 0, patch: '@@ -1 +1,2 @@\n const active = true;\n+const retries = 1;' }],
    } });
    const matching = await github.getPullRequest({ owner: 'example', name: 'intent' }, pull.number);
    vi.spyOn(github, 'getPullRequest').mockImplementation(async () => {
      entered.release();
      await release.promise;
      return matching;
    });
    vi.spyOn(github, 'listPullRequests').mockResolvedValue([{ ...matching, body: 'Current explanatory text' }]);
    const git = new MockGitClient();
    vi.spyOn(git, 'diff').mockRejectedValue(new Error('No clone'));
    const classifier = new MockLLMProvider('openai', { structured: classified });
    const { app, reviewer } = createApp(classifier, github, git);
    const api = await app;
    const generation = Promise.resolve(api.inject({ method: 'POST', url: `/pulls/${pull.id}/intent` }));
    try {
      expect(await Promise.race([entered.promise.then(() => 'entered'), generation.then(({ statusCode }) => statusCode)])).toBe('entered');
      expect((await api.inject({ method: 'POST', url: `/repos/${repoId}/poll` })).statusCode).toBe(200);
      release.release();
      expect((await generation).statusCode).toBe(200);
      expect(reviewer.calls).toHaveLength(0);
      const request = classifier.calls.find(({ method }) => method === 'completeStructured')?.req as StructuredRequest<unknown>;
      expect(request.messages[1]?.content).toContain('Current explanatory text');
      expect(request.messages[1]?.content).not.toContain('Old explanatory text');
      expect(await db.select({ path: t.prFiles.path }).from(t.prFiles).where(eq(t.prFiles.prId, pull.id)))
        .toEqual([{ path: 'service.ts' }]);
    } finally {
      release.release();
      await generation;
      await api.close();
    }
  });

  it('pins a legacy base ref before loading the diff and publishes the resolved revision', async () => {
    const pull = await insertLegacyPull(24);
    const resolve = vi.fn(async () => BASE);
    const git = Object.assign(new MockGitClient({ diff: DIFF }), { resolveCommit: resolve });
    const diff = vi.spyOn(git, 'diff');
    const api = await createApp(new MockLLMProvider('openai', { structured: classified }), undefined, git).app;
    try {
      expect((await api.inject({ method: 'POST', url: `/pulls/${pull.id}/intent` })).statusCode).toBe(200);
      expect(resolve).toHaveBeenCalledWith(expect.anything(), pull.base);
      expect(diff).toHaveBeenCalledWith(expect.anything(), BASE, HEAD);
      expect((await api.inject(`/pulls/${pull.id}/intent`)).json<PullIntent>().revision).toEqual({ head_sha: HEAD, base_sha: BASE });
    } finally {
      await api.close();
    }
  });

  it('rolls back the launch attempt and all run rows when one target cannot be queued', async () => {
    const pull = await insertLegacyPull(23);
    const api = await createApp(new MockLLMProvider()).app;
    const [valid, missing] = await api.container.agentsRepo.listEnabled(workspaceId);
    try {
      vi.spyOn(api.container.agentsRepo, 'listEnabled').mockResolvedValueOnce([valid!, missing!]);
      await pg.handle.db.delete(t.agents).where(eq(t.agents.id, missing!.id));
      const response = await api.inject({ method: 'POST', url: `/pulls/${pull.id}/review`, payload: { all: true } });
      expect(response.statusCode).toBe(500);
      const db = pg.handle.db;
      expect(await db.select().from(t.agentRuns).where(eq(t.agentRuns.prId, pull.id))).toEqual([]);
      const [current] = await db.select().from(t.pullRequests).where(eq(t.pullRequests.id, pull.id));
      expect(current?.intentAttempt).toBe(0);
    } finally {
      await api.close();
      await pg.handle.db.insert(t.agents).values(missing!).onConflictDoNothing();
    }
  });

  it.each(['incomplete', 'unavailable'] as const)('reviews the diff when Intent is %s and records safe diagnostics', async (status) => {
    const pull = await insertLegacyPull(status === 'incomplete' ? 25 : 26);
    const db = pg.handle.db;
    await db.update(t.pullRequests).set({ body: 'Requirements are in docs/spec.md.' }).where(eq(t.pullRequests.id, pull.id));
    const classifier = new MockLLMProvider('openai', {
      structured: { ...classified, assessment: 'delegated', source_ids: ['ref-1'] },
    });
    if (status === 'unavailable') {
      vi.spyOn(classifier, 'completeStructured').mockRejectedValue(new Error('Provider details should stay private'));
    }
    const git = new MockGitClient({ diff: DIFF.replaceAll('service.ts', 'db/migrations/002.sql') });
    const { app, reviewer } = createApp(classifier, new MockGitHubClient(), git);
    const api = await app;
    try {
      const generated = await api.inject({ method: 'POST', url: `/pulls/${pull.id}/intent` });
      expect(generated.statusCode).toBe(200);
      expect(generated.json<PullIntent>().status).toBe(status);
      expect(reviewer.calls).toHaveLength(0);
      const response = await api.inject({ method: 'POST', url: `/pulls/${pull.id}/review`, payload: { all: true } });
      expect(response.statusCode).toBe(200);
      const runs = await waitForPrRuns(db, pull.id, { expected: 2 });
      expect(runs.map((run) => run.status)).toEqual(['done', 'done']);
      expect(reviewer.calls.filter(({ method }) => method === 'completeStructured')).toHaveLength(2);
      const snapshot = (await api.inject(`/pulls/${pull.id}/intent`)).json<PullIntent>();
      expect(snapshot.status).toBe(status);
      const trace = (await api.inject(`/runs/${runs[0]!.id}/trace`)).json<RunTrace>();
      if (status === 'incomplete') {
        expect(snapshot).toMatchObject({
          confidence: 'low',
          risk_areas: ['Database migration files changed'],
          risk_area_details: [{ label: 'Database migration files changed', level: 'medium' }],
        });
        expect(trace.intent).toMatchObject({ source_failures: { unavailable: 1 } });
        expect(trace.log.some(({ msg }) => msg.includes('source failures: 1 unavailable'))).toBe(true);
      } else {
        expect(trace.intent).toMatchObject({ status: 'unavailable' });
        expect(snapshot.model_call).toMatchObject({
          model: 'google/gemini-2.5-flash-lite', blocks: expect.arrayContaining(['system', 'pull-request']),
        });
        expect(classifier.completeStructured).toHaveBeenCalledTimes(1);
        expect(JSON.stringify({ snapshot, trace })).not.toContain('Provider details should stay private');
      }
    } finally {
      await api.close();
    }
  });

  it('updates Intent without reviewing, then reuses it for Run All and persists only safe call metadata', async () => {
    const db = pg.handle.db;
    const body = `Retry settings are lost on restart. Restore them at startup. See [specification](docs/spec.md?token=${SECRET_MARKER}).`;
    await db.update(t.pullRequests).set({ body }).where(eq(t.pullRequests.id, prId));
    const classifier = new MockLLMProvider('openai', { structured: { ...classified, source_ids: ['ref-1'] } });
    const classifierEntered = openGate();
    const classifierRelease = openGate();
    const complete = classifier.completeStructured.bind(classifier);
    vi.spyOn(classifier, 'completeStructured').mockImplementation(async (request) => {
      classifierEntered.release();
      await classifierRelease.promise;
      return { ...await complete(request), costUsd: 0.002, costSource: 'reported' };
    });
    const gh = new MockGitHubClient({ pulls: [] });
    const git = new MockGitClient({
      diff: DIFF.replace('export const retry = 2;', `export const retry = 2; // ${DIFF_MARKER}`),
      files: { 'docs/spec.md': `Use the stored retries after startup. ${SOURCE_MARKER}` },
    });
    const { app, reviewer } = createApp(classifier, gh, git, `Provider echoed ${SECRET_MARKER}`);
    const api = await app;
    let generation: PromiseLike<Awaited<ReturnType<typeof api.inject>>> | undefined;
    let streamReader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    const streamController = new AbortController();
    try {
      expect((await api.inject(`/pulls/${prId}/intent`)).json<PullIntent>().status).toBe('not_generated');
      const classifierMetadata = {
        model: 'google/gemini-2.5-flash-lite', estimated_tokens: expect.any(Number),
        blocks: expect.arrayContaining(['system', 'pull-request', 'indirect-evidence', 'sources']),
        source_ids: expect.arrayContaining(['pr', 'ref-1']),
      };
      const address = await api.listen({ port: 0, host: '127.0.0.1' });
      const operationId = randomUUID();
      generation = Promise.resolve(api.inject({
        method: 'POST', url: `/pulls/${prId}/intent`, payload: { operation_id: operationId },
      }));
      expect(await Promise.race([classifierEntered.promise.then(() => 'entered'), generation.then(({ statusCode }) => statusCode)])).toBe('entered');
      const stream = await fetch(`${address}/pulls/${prId}/intent/events/${operationId}`, {
        signal: AbortSignal.any([streamController.signal, AbortSignal.timeout(4_000)]),
      });
      const live = await waitForLiveModelCall(stream);
      streamReader = live.reader;
      expect(live.call.data).toMatchObject(classifierMetadata);
      expect(live.call.data).toMatchObject({
        event: 'prompt_assembly', operation: 'intent', correlation_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        sections: expect.arrayContaining([
          { name: 'source-excerpt', source: 'document_excerpt', characters: expect.any(Number) },
        ]),
      });
      expect(live.call.msg).toContain('source-excerpt (document_excerpt,');
      expect(live.call.msg).not.toContain(operationId);
      for (const marker of [DIFF_MARKER, SECRET_MARKER, SOURCE_MARKER]) {
        expect(live.payload).not.toContain(marker);
      }
      expect(reviewer.calls).toHaveLength(0);
      expect((await api.inject(`/pulls/${prId}/intent`)).json<PullIntent>().status).toBe('not_generated');
      classifierRelease.release();
      const generated = await generation;
      expect(generated.statusCode).toBe(200);
      expect(generated.json<PullIntent>()).toMatchObject({
        status: 'ready', summary: classified.summary, in_scope: classified.in_scope, out_of_scope: [],
        provider: 'openrouter', model: 'google/gemini-2.5-flash-lite', revision: { head_sha: HEAD, base_sha: BASE },
        sources: expect.arrayContaining([expect.objectContaining({ id: 'ref-1', status: 'used' })]),
      });
      expect((await api.inject(`/pulls/${prId}/intent`)).json<PullIntent>()).toEqual(generated.json());
      expect((await api.inject(`/pulls/${prId}/runs`)).json()).toEqual([]);
      expect(reviewer.calls).toHaveLength(0);
      expect(classifier.completeStructured).toHaveBeenCalledTimes(1);
      const classifierInput = classifier.calls[0]?.req as StructuredRequest<unknown>;
      expect(classifierInput.model).toBe('google/gemini-2.5-flash-lite');
      expect(classifierInput.messages[1]?.content).toContain(SOURCE_MARKER);
      expect(classifierInput.messages[1]?.content).toContain('Retry settings are lost on restart');
      expect(classifierInput.messages[1]?.content).toContain('service.ts');
      expect(classifierInput.messages[1]?.content).not.toContain(DIFF_MARKER);
      expect(generated.json<PullIntent>().model_call).toMatchObject(classifierMetadata);
      const [usage] = await db.select().from(t.prIntentUsage).where(eq(t.prIntentUsage.prId, prId));
      expect(usage?.modelCall).toMatchObject(classifierMetadata);
      expect(JSON.stringify(usage?.modelCall)).not.toContain(SOURCE_MARKER);
      expect(JSON.stringify(usage?.modelCall)).not.toContain(SECRET_MARKER);

      const response = await api.inject({ method: 'POST', url: `/pulls/${prId}/review`, payload: { all: true } });
      expect(response.statusCode).toBe(200);
      const { runs } = response.json<{ runs: { run_id: string }[] }>();
      expect(runs).toHaveLength(2);
      const finished = await waitForPrRuns(db, prId, { expected: 2 });
      expect(finished.map(({ status }) => status)).toEqual(['done', 'done']);
      expect(classifier.completeStructured).toHaveBeenCalledTimes(1);
      const reviewRequests = reviewer.calls.filter(({ method }) => method === 'completeStructured').map(({ req }) => req as StructuredRequest<unknown>);
      expect(reviewRequests).toHaveLength(2);
      for (const request of reviewRequests) {
        expect(request.messages[1]?.content).toContain(classified.summary);
        expect(request.messages[1]?.content).toContain(DIFF_MARKER);
      }
      for (const run of runs) {
        const trace = (await api.inject(`/runs/${run.run_id}/trace`)).json<RunTrace>();
        const [saved] = await db.select({ trace: t.runTraces.trace }).from(t.runTraces).where(eq(t.runTraces.runId, run.run_id));
        expect(saved?.trace.model_calls).toEqual(trace.model_calls);
        const events = await api.inject(`/runs/${run.run_id}/events`);
        expect(events.statusCode).toBe(200);
        for (const marker of [DIFF_MARKER, SECRET_MARKER, SOURCE_MARKER, classified.summary]) {
          expect(JSON.stringify(saved?.trace)).not.toContain(marker);
          expect(events.payload).not.toContain(marker);
        }
        expect(trace.intent).toMatchObject({ status: 'ready' });
        const reviewMetadata = expect.objectContaining({
          model: 'gpt-4.1', estimated_tokens: expect.any(Number),
          blocks: expect.arrayContaining(['system', 'pr-intent', 'diff']),
          source_ids: expect.arrayContaining(['pr', 'ref-1']),
        });
        expect(trace.model_calls).toEqual([reviewMetadata]);
        expect(parseRunEvents(events.payload)).toContainEqual(expect.objectContaining({ kind: 'tool', data: reviewMetadata }));
        expect(parseRunEvents(events.payload)).toContainEqual(expect.objectContaining({ kind: 'tool', data: expect.objectContaining({
          event: 'prompt_assembly', operation: 'review', correlation_id: run.run_id,
          sections: expect.arrayContaining([{ name: 'diff', source: 'git_diff', characters: expect.any(Number) }]),
        }) }));
        expect(trace.log.map(({ msg }) => msg).join('\n')).toContain('Intent ready');
      }
      const [pull] = (await api.inject(`/repos/${repoId}/pulls`)).json();
      expect(pull.cost_usd).toBeCloseTo(0.004, 6);
    } finally {
      classifierRelease.release();
      await generation;
      await streamReader?.cancel();
      streamController.abort();
      await api.close();
    }
  });

  it('publishes the new revision when an older same-SHA launch finishes last', async () => {
    const oldEntered = openGate();
    const releaseOld = openGate();
    const newIntent = 'Keep retry settings across restarts after import.';
    const classifier = new MockLLMProvider('openai', { structured: { ...classified, summary: newIntent } });
    const old = new MockLLMProvider('openai', { structured: { ...classified, summary: 'Older result' } });
    const complete = classifier.completeStructured.bind(classifier);
    vi.spyOn(classifier, 'completeStructured').mockImplementation(async (request) => {
      if (request.messages[1]?.content.includes('Previous description')) {
        oldEntered.release();
        await releaseOld.promise;
        return old.completeStructured(request);
      }
      return { ...await complete(request), costUsd: 0.003, costSource: 'estimated' };
    });
    const gh = new MockGitHubClient({ detail: {
      number: 8, head_sha: HEAD, base_sha: BASE, body: 'Edited description with the same SHA.',
      updated_at: '2026-11-29T09:00:00Z',
    } });
    const { app } = createApp(classifier, gh);
    const api = await app;
    const db = pg.handle.db;
    const launch = () => Promise.resolve(api.inject({ method: 'POST', url: `/pulls/${prId}/intent` }));
    let older: ReturnType<typeof launch> | undefined;
    try {
      await db.update(t.pullRequests).set({ body: 'Previous description with the same SHA.' }).where(eq(t.pullRequests.id, prId));
      older = launch();
      expect(await Promise.race([oldEntered.promise.then(() => 'entered'), older.then(({ statusCode }) => statusCode)])).toBe('entered');
      expect((await api.inject(`/pulls/${prId}`)).statusCode).toBe(200);
      expect((await api.inject(`/pulls/${prId}/intent`)).json<PullIntent>().status).toBe('not_generated');
      expect((await launch()).statusCode).toBe(200);
      expect((await api.inject(`/pulls/${prId}/intent`)).json<PullIntent>().summary).toBe(newIntent);
      releaseOld.release();
      const late = await older;
      expect(late.statusCode).toBe(200);
      expect(late.json<PullIntent>().summary).toBe(newIntent);
      expect((await api.inject(`/pulls/${prId}/intent`)).json<PullIntent>().summary).toBe(newIntent);
      const usage = await db.select().from(t.prIntentUsage).where(eq(t.prIntentUsage.prId, prId));
      expect(usage.map(({ costUsd }) => costUsd)).toEqual(expect.arrayContaining([0.001, 0.003]));
    } finally {
      releaseOld.release();
      await older;
      await api.close();
    }
  });
  it('reads existing legacy Intent and scopes results to the active workspace', async () => {
    const db = pg.handle.db;
    const [other] = await db.insert(t.workspaces).values({ name: 'Other workspace' }).returning();
    const [otherRepo] = await db.insert(t.repos).values({
      workspaceId: other!.id, owner: 'private', name: 'scope-check', fullName: 'private/scope-check',
    }).returning();
    const [external, legacy] = await db.insert(t.pullRequests).values([
      { workspaceId: other!.id, repoId: otherRepo!.id, number: 2, author: 'bot', title: 'Other PR', branch: 'feature', base: 'main', headSha: HEAD },
      { workspaceId, repoId, number: 9, author: 'bot', title: 'Legacy PR', branch: 'feature', base: 'main', headSha: HEAD },
    ]).returning();
    await db.insert(t.prIntent).values([
      { prId: external!.id, intent: 'Private result' },
      { prId: legacy!.id, intent: 'Existing motivation', inScope: ['Keep scope'], riskAreas: ['Previously recorded concern'] },
    ]);
    const { app } = createApp(new MockLLMProvider());
    const api = await app;
    try {
      expect((await api.inject(`/pulls/${external!.id}/intent`)).statusCode).toBe(404);
      expect((await api.inject({ method: 'POST', url: `/pulls/${external!.id}/intent` })).statusCode).toBe(404);
      expect((await api.inject(`/pulls/${external!.id}/intent/events/${randomUUID()}`)).statusCode).toBe(404);
      expect((await api.inject(`/pulls/${legacy!.id}/intent`)).json<PullIntent>()).toMatchObject({
        status: 'ready', confidence: null, revision: null, generated_at: null,
        summary: 'Existing motivation', in_scope: ['Keep scope'],
        risk_areas: ['Previously recorded concern'],
        risk_area_details: [{ label: 'Previously recorded concern', level: null }],
        reason: expect.stringContaining('unknown revision'),
      });
    } finally {
      await api.close();
    }
  });

  it('keeps immutable citations and invalidates the cache when a linked branch document changes', async () => {
    const spec = 'https://github.com/example/intent/blob/specs/docs/spec.md';
    const db = pg.handle.db;
    await db.update(t.pullRequests).set({ body: `Restore saved settings. Requirements are in [the specification](${spec}).` })
      .where(eq(t.pullRequests.id, prId));
    const [agent] = await db.select().from(t.agents).where(eq(t.agents.enabled, true));
    let version = 'Write retry values only.';
    let revision = 'c'.repeat(40);
    const github = Object.assign(new MockGitHubClient(), {
      getFileAt: vi.fn(async () => ({ sha: revision, text: version })),
    });
    const classifier = new MockLLMProvider('openai', { structured: { ...classified, source_ids: ['ref-1'] } });
    vi.spyOn(classifier, 'completeStructured');
    const { app, reviewer } = createApp(classifier, github);
    const api = await app;
    try {
      let expected = (await db.select().from(t.agentRuns).where(eq(t.agentRuns.prId, prId))).length;
      const generate = async () => {
        const response = await api.inject({ method: 'POST', url: `/pulls/${prId}/intent` });
        expect(response.statusCode).toBe(200);
        return response.json<PullIntent>();
      };
      const review = async () => {
        const response = await api.inject({
          method: 'POST', url: `/pulls/${prId}/review`, payload: { agentId: agent!.id },
        });
        expect(response.statusCode).toBe(200);
        await waitForPrRuns(db, prId, { expected: ++expected });
        return (reviewer.calls.at(-1)?.req as StructuredRequest<unknown>).messages[1]?.content;
      };
      const first = await generate();
      const firstRequest = classifier.calls[0]?.req as StructuredRequest<unknown>;
      expect(firstRequest.messages[1]?.content).toContain(version);
      expect(first.sources).toContainEqual(expect.objectContaining({ status: 'used', url: spec.replace('/specs/', `/${revision}/`) }));
      expect(first).toEqual(await generate());
      expect(await review()).toContain(classified.summary);
      expect(classifier.completeStructured).toHaveBeenCalledTimes(1);
      version = 'Write all settings that are active.';
      revision = 'd'.repeat(40);
      expect(await review()).not.toContain('## PR Intent');
      expect(classifier.completeStructured).toHaveBeenCalledTimes(1);
      const latest = await generate();
      expect(latest.sources).toContainEqual(expect.objectContaining({ status: 'used', url: spec.replace('/specs/', `/${revision}/`) }));
      expect(classifier.completeStructured).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(latest)).not.toContain(version);
      expect((await api.inject({
        method: 'PUT', url: '/settings',
        payload: { feature_models: { review_intent: { provider: 'openrouter', model: 'chosen-intent-model' } } },
      })).statusCode).toBe(200);
      expect(await review()).not.toContain('## PR Intent');
      expect(classifier.completeStructured).toHaveBeenCalledTimes(2);
      expect(await generate()).toMatchObject({ model: 'chosen-intent-model' });
      expect(classifier.completeStructured).toHaveBeenCalledTimes(3);
      expect((classifier.calls.at(-1)?.req as StructuredRequest<unknown>).model).toBe('chosen-intent-model');
      expect(await review()).toContain(classified.summary);
      expect((reviewer.calls.at(-1)?.req as StructuredRequest<unknown>).model).toBe('gpt-4.1');
      expect(classifier.completeStructured).toHaveBeenCalledTimes(3);
    } finally {
      await api.close();
    }
  });
});
