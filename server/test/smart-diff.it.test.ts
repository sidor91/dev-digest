import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { SmartDiffResponse } from '../src/vendor/shared/contracts/review-api.js';
import { MockEmbedder, MockLLMProvider, MockSecretsProvider } from '../src/adapters/mocks.js';
import { buildApp } from '../src/app.js';
import { seed } from '../src/db/seed.js';
import * as t from '../src/db/schema.js';
import { loadConfig } from '../src/platform/config.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';

const d = await dockerAvailable() ? describe : describe.skip;

d('Smart Diff HTTP and local snapshot', () => {
  let pg: PgFixture;
  beforeAll(async () => { pg = await startPg(); await seed(pg.handle.db); });
  afterAll(async () => { await pg?.stop(); });

  it('scopes the PR, returns grouped local files and latest review lines without calling a model', async () => {
    const db = pg.handle.db;
    const [workspace] = await db.select().from(t.workspaces);
    const [foreignWorkspace] = await db.insert(t.workspaces).values({ name: 'Foreign Smart Diff' }).returning();
    const [repo] = await db.insert(t.repos).values({ workspaceId: workspace!.id, owner: 'smart', name: 'diff', fullName: 'smart/diff' }).returning();
    const [foreignRepo] = await db.insert(t.repos).values({ workspaceId: foreignWorkspace!.id, owner: 'foreign', name: 'diff', fullName: 'foreign/diff' }).returning();
    const pull = { number: 42, title: 'Smart Diff', author: 'reviewer', branch: 'feature', base: 'main', headSha: 'head', baseSha: 'base', detailHeadSha: 'head', detailBaseSha: 'base' };
    const [pr] = await db.insert(t.pullRequests).values({ ...pull, workspaceId: workspace!.id, repoId: repo!.id }).returning();
    const [foreignPr] = await db.insert(t.pullRequests).values({ ...pull, workspaceId: foreignWorkspace!.id, repoId: foreignRepo!.id }).returning();
    await db.insert(t.prFiles).values([
      { prId: pr!.id, path: 'src/main.ts', additions: 3, deletions: 2 },
      { prId: pr!.id, path: 'pnpm-lock.yaml', additions: 1, deletions: 0 },
    ]);
    const llm = new MockLLMProvider();
    const app = await buildApp({ config: loadConfig({ ...process.env, NODE_ENV: 'test' } as NodeJS.ProcessEnv), db, overrides: { secrets: new MockSecretsProvider(), embedder: new MockEmbedder(), llm: { openai: llm } } });
    try {
      const get = () => app.inject({ method: 'GET', url: `/pulls/${pr!.id}/smart-diff` });
      const before = await get();
      expect(before.statusCode).toBe(200);
      const initial = SmartDiffResponse.parse(before.json());
      expect(initial.groups.map(g => g.role)).toEqual(['core', 'tests', 'wiring', 'docs', 'boilerplate']);
      expect(initial.groups[0]!.files).toMatchObject([{ path: 'src/main.ts', finding_lines: [] }]);
      expect(initial.groups[4]!.files).toMatchObject([{ path: 'pnpm-lock.yaml', finding_lines: [] }]);
      expect(initial.split_suggestion).toEqual({ too_big: false, total_lines: 6, proposed_splits: [] });
      expect((await app.inject({ method: 'GET', url: '/pulls/not-a-uuid/smart-diff' })).statusCode).toBe(422);
      expect((await app.inject({ method: 'GET', url: `/pulls/${foreignPr!.id}/smart-diff` })).statusCode).toBe(404);

      const [review] = await db.insert(t.reviews).values({ workspaceId: workspace!.id, prId: pr!.id, kind: 'review', createdAt: new Date('2026-01-01T00:00:00Z') }).returning();
      await db.insert(t.findings).values([9, 2, 9].map(startLine => ({ reviewId: review!.id, file: 'src/main.ts', startLine, endLine: startLine, severity: 'WARNING', category: 'bug', title: 'Issue', rationale: 'Reason', confidence: 1 })));
      const after = await get();
      expect(after.statusCode).toBe(200);
      expect(SmartDiffResponse.parse(after.json()).groups[0]!.files[0]!.finding_lines).toEqual([2, 9]);
      await db.insert(t.reviews).values({ workspaceId: workspace!.id, prId: pr!.id, kind: 'review', createdAt: new Date('2026-01-02T00:00:00Z') });
      expect(SmartDiffResponse.parse((await get()).json()).groups[0]!.files[0]!.finding_lines).toEqual([]);
      await db.update(t.pullRequests).set({ headSha: 'new-head' }).where(eq(t.pullRequests.id, pr!.id));
      expect(SmartDiffResponse.parse((await get()).json()).groups.every(g => g.files.length === 0)).toBe(true);
      expect(llm.calls).toEqual([]);
    } finally { await app.close(); }
  });
});
