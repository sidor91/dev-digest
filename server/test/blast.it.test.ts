import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BlastRadius } from '@devdigest/shared';
import { MockSecretsProvider } from '../src/adapters/mocks.js';
import { buildApp } from '../src/app.js';
import { seed } from '../src/db/seed.js';
import * as t from '../src/db/schema.js';
import { loadConfig } from '../src/platform/config.js';
import type { BlastResult, IndexState, RepoIntel } from '../src/modules/repo-intel/types.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';

const d = await dockerAvailable() ? describe : describe.skip;

const blastAnswer: BlastResult = {
  changedSymbols: [
    { file: 'src/rate.ts', name: 'rateLimit', kind: 'function' },
    { file: 'src/util.ts', name: 'unusedHelper', kind: 'function' },
  ],
  callers: [
    { file: 'src/routes/public.ts', symbol: 'publicRouter', viaSymbol: 'rateLimit', line: 23, rank: 0.5 },
    { file: 'src/jobs/nightly.ts', symbol: 'runNightly', viaSymbol: 'rateLimit', line: 7, rank: 0.9 },
  ],
  impactedEndpoints: ['GET /public'],
  factsByFile: {
    'src/routes/public.ts': { endpoints: ['GET /public'], crons: [] },
    'src/jobs/nightly.ts': { endpoints: [], crons: ['0 * * * *'] },
  },
  degraded: false,
};

function stubRepoIntel(
  lastIndexedSha = 'indexed-sha',
  overrides: { indexState?: Partial<IndexState>; blast?: Partial<BlastResult> } = {},
) {
  const blastCalls: { repoId: string; changedFiles: string[] }[] = [];
  const unused = () => { throw new Error('not used in this test'); };
  const stub = {
    indexRepo: unused, refreshIndex: unused, getRepoMap: unused, getFileRank: unused,
    getSymbolsInFiles: unused, getCallerSignatures: unused, getUnresolvedReferences: unused,
    getConventionSamples: unused, getTopFilesByRank: unused, getCriticalPaths: unused,
    async getBlastRadius(repoId: string, changedFiles: string[]) {
      blastCalls.push({ repoId, changedFiles });
      return { ...blastAnswer, ...overrides.blast };
    },
    async getIndexState(repoId: string): Promise<IndexState> {
      return {
        repoId, status: 'full', filesIndexed: 2, filesSkipped: 0, durationMs: 1,
        lastIndexedSha, indexerVersion: 1, updatedAt: new Date('2026-01-01T00:00:00Z'),
        ...overrides.indexState,
      };
    },
  } as unknown as RepoIntel;
  return { stub, blastCalls };
}

d('Blast radius HTTP route', () => {
  let pg: PgFixture;
  beforeAll(async () => { pg = await startPg(); await seed(pg.handle.db); });
  afterAll(async () => { await pg?.stop(); });

  it('serves the grouped blast radius of a seeded pull from the repo-intel facade', async () => {
    const db = pg.handle.db;
    const [workspace] = await db.select().from(t.workspaces);
    const [repo] = await db.insert(t.repos).values({ workspaceId: workspace!.id, owner: 'blast', name: 'radius', fullName: 'blast/radius' }).returning();
    const [pr] = await db.insert(t.pullRequests).values({
      number: 7, title: 'Blast', author: 'reviewer', branch: 'feature', base: 'main',
      headSha: 'head', baseSha: 'base', detailHeadSha: 'head', detailBaseSha: 'base',
      workspaceId: workspace!.id, repoId: repo!.id,
    }).returning();
    await db.insert(t.prFiles).values([
      { prId: pr!.id, path: 'src/util.ts', additions: 1, deletions: 0 },
      { prId: pr!.id, path: 'src/rate.ts', additions: 4, deletions: 2 },
    ]);
    const { stub, blastCalls } = stubRepoIntel();
    const config = loadConfig({ ...process.env, NODE_ENV: 'test', REPO_INTEL_ENABLED: 'true' } as NodeJS.ProcessEnv);
    const app = await buildApp({ config, db, overrides: { secrets: new MockSecretsProvider(), repoIntel: stub } });
    try {
      const res = await app.inject({ method: 'GET', url: `/pulls/${pr!.id}/blast` });
      expect(res.statusCode).toBe(200);
      const body = BlastRadius.parse(res.json());

      expect(body.changed_symbols).toEqual([
        { name: 'rateLimit', file: 'src/rate.ts', kind: 'function' },
        { name: 'unusedHelper', file: 'src/util.ts', kind: 'function' },
      ]);
      expect(body.downstream).toEqual([
        {
          symbol: 'rateLimit',
          callers: [
            { name: 'runNightly', file: 'src/jobs/nightly.ts', line: 7 },
            { name: 'publicRouter', file: 'src/routes/public.ts', line: 23 },
          ],
          endpoints_affected: ['GET /public'],
          crons_affected: ['0 * * * *'],
        },
      ]);
      expect(body.summary).toBe('2 symbols · 2 callers · 1 endpoint · 1 cron');
      expect(body.degraded).toBe(false);
      expect(body.reason).toBeUndefined();

      expect(blastCalls).toEqual([{ repoId: repo!.id, changedFiles: ['src/rate.ts', 'src/util.ts'] }]);
    } finally { await app.close(); }
  });

  async function seedPull(name: string, headSha: string, detailHeadSha: string = headSha) {
    const db = pg.handle.db;
    const [workspace] = await db.select().from(t.workspaces);
    const [repo] = await db.insert(t.repos).values({ workspaceId: workspace!.id, owner: 'blast', name, fullName: `blast/${name}` }).returning();
    const [pr] = await db.insert(t.pullRequests).values({
      number: 8, title: 'Link sha', author: 'reviewer', branch: 'feature', base: 'main',
      headSha, baseSha: 'base', detailHeadSha, detailBaseSha: 'base',
      workspaceId: workspace!.id, repoId: repo!.id,
    }).returning();
    await db.insert(t.prFiles).values([{ prId: pr!.id, path: 'src/rate.ts', additions: 4, deletions: 2 }]);
    return pr!;
  }

  async function linkShaFor(pr: { id: string }, lastIndexedSha: string) {
    const { stub } = stubRepoIntel(lastIndexedSha);
    const config = loadConfig({ ...process.env, NODE_ENV: 'test', REPO_INTEL_ENABLED: 'true' } as NodeJS.ProcessEnv);
    const app = await buildApp({ config, db: pg.handle.db, overrides: { secrets: new MockSecretsProvider(), repoIntel: stub } });
    try {
      const res = await app.inject({ method: 'GET', url: `/pulls/${pr.id}/blast` });
      expect(res.statusCode).toBe(200);
      return BlastRadius.parse(res.json()).link_sha;
    } finally { await app.close(); }
  }

  it('points link_sha at the indexed commit when the index state has one', async () => {
    const pr = await seedPull('link-indexed', 'pr-head-sha');
    expect(await linkShaFor(pr, 'indexed-sha')).toBe('indexed-sha');
  });

  it('falls back to the pull request head sha when the index state sha is empty', async () => {
    const pr = await seedPull('link-head', 'pr-head-sha');
    expect(await linkShaFor(pr, '')).toBe(pr.headSha);
  });

  it('reports flag_off as degraded even when the index state is also failed', async () => {
    const pr = await seedPull('degraded-flag-off', 'pr-head-sha');
    const { stub } = stubRepoIntel('indexed-sha', {
      indexState: { status: 'failed', degraded: true, degradedReason: 'index_failed' },
    });
    const config = loadConfig({ ...process.env, NODE_ENV: 'test', REPO_INTEL_ENABLED: 'false' } as NodeJS.ProcessEnv);
    const app = await buildApp({ config, db: pg.handle.db, overrides: { secrets: new MockSecretsProvider(), repoIntel: stub } });
    try {
      const res = await app.inject({ method: 'GET', url: `/pulls/${pr.id}/blast` });
      expect(res.statusCode).toBe(200);
      const body = BlastRadius.parse(res.json());
      expect(body.degraded).toBe(true);
      expect(body.reason).toBe('flag_off');
    } finally { await app.close(); }
  });

  it('reports index_failed as degraded when the flag is on and the index state failed', async () => {
    const pr = await seedPull('degraded-index-failed', 'pr-head-sha');
    const { stub } = stubRepoIntel('indexed-sha', {
      indexState: { status: 'failed', degraded: true, degradedReason: 'index_failed' },
    });
    const config = loadConfig({ ...process.env, NODE_ENV: 'test', REPO_INTEL_ENABLED: 'true' } as NodeJS.ProcessEnv);
    const app = await buildApp({ config, db: pg.handle.db, overrides: { secrets: new MockSecretsProvider(), repoIntel: stub } });
    try {
      const res = await app.inject({ method: 'GET', url: `/pulls/${pr.id}/blast` });
      expect(res.statusCode).toBe(200);
      const body = BlastRadius.parse(res.json());
      expect(body.degraded).toBe(true);
      expect(body.reason).toBe('index_failed');
    } finally { await app.close(); }
  });

  it('reports repo_too_large as degraded when the flag is on and the index state carries it', async () => {
    const pr = await seedPull('degraded-repo-too-large', 'pr-head-sha');
    const { stub } = stubRepoIntel('indexed-sha', {
      indexState: { status: 'degraded', degraded: true, degradedReason: 'repo_too_large', reason: 'repo_too_large' },
    });
    const config = loadConfig({ ...process.env, NODE_ENV: 'test', REPO_INTEL_ENABLED: 'true' } as NodeJS.ProcessEnv);
    const app = await buildApp({ config, db: pg.handle.db, overrides: { secrets: new MockSecretsProvider(), repoIntel: stub } });
    try {
      const res = await app.inject({ method: 'GET', url: `/pulls/${pr.id}/blast` });
      expect(res.statusCode).toBe(200);
      const body = BlastRadius.parse(res.json());
      expect(body.degraded).toBe(true);
      expect(body.reason).toBe('repo_too_large');
    } finally { await app.close(); }
  });

  it('reports no_data as degraded when the flag is on and the index state is missing or degraded', async () => {
    const cases: { name: string; indexState: Partial<IndexState> }[] = [
      {
        name: 'degraded-no-index-state',
        indexState: {
          status: 'degraded', filesIndexed: 0, filesSkipped: 0, durationMs: 0, reason: 'no_data',
          lastIndexedSha: '', degraded: true, degradedReason: 'no_data',
        },
      },
      {
        name: 'degraded-stored-degraded',
        indexState: { status: 'degraded', degraded: true, degradedReason: 'index_failed' },
      },
    ];
    for (const c of cases) {
      const pr = await seedPull(c.name, 'pr-head-sha');
      const { stub } = stubRepoIntel('indexed-sha', { indexState: c.indexState });
      const config = loadConfig({ ...process.env, NODE_ENV: 'test', REPO_INTEL_ENABLED: 'true' } as NodeJS.ProcessEnv);
      const app = await buildApp({ config, db: pg.handle.db, overrides: { secrets: new MockSecretsProvider(), repoIntel: stub } });
      try {
        const res = await app.inject({ method: 'GET', url: `/pulls/${pr.id}/blast` });
        expect(res.statusCode, c.name).toBe(200);
        const body = BlastRadius.parse(res.json());
        expect(body.degraded, c.name).toBe(true);
        expect(body.reason, c.name).toBe('no_data');
      } finally { await app.close(); }
    }
  });

  it('reports no_data as degraded when the stored diff is stale and the changed files read back empty', async () => {
    const pr = await seedPull('degraded-stale-diff', 'new-head-sha', 'old-head-sha');
    const { stub, blastCalls } = stubRepoIntel('indexed-sha', {
      blast: { changedSymbols: [], callers: [], impactedEndpoints: [], factsByFile: {}, degraded: false },
    });
    const config = loadConfig({ ...process.env, NODE_ENV: 'test', REPO_INTEL_ENABLED: 'true' } as NodeJS.ProcessEnv);
    const app = await buildApp({ config, db: pg.handle.db, overrides: { secrets: new MockSecretsProvider(), repoIntel: stub } });
    try {
      const res = await app.inject({ method: 'GET', url: `/pulls/${pr.id}/blast` });
      expect(res.statusCode).toBe(200);
      const body = BlastRadius.parse(res.json());
      expect(body.degraded).toBe(true);
      expect(body.reason).toBe('no_data');
      expect(blastCalls.map((c) => c.changedFiles)).toEqual([[]]);
    } finally { await app.close(); }
  });

  it('reports index_partial as degraded when the index state is partial, and the callers stay in downstream', async () => {
    const pr = await seedPull('degraded-index-partial', 'pr-head-sha');
    const { stub } = stubRepoIntel('indexed-sha', { indexState: { status: 'partial' } });
    const config = loadConfig({ ...process.env, NODE_ENV: 'test', REPO_INTEL_ENABLED: 'true' } as NodeJS.ProcessEnv);
    const app = await buildApp({ config, db: pg.handle.db, overrides: { secrets: new MockSecretsProvider(), repoIntel: stub } });
    try {
      const res = await app.inject({ method: 'GET', url: `/pulls/${pr.id}/blast` });
      expect(res.statusCode).toBe(200);
      const body = BlastRadius.parse(res.json());
      expect(body.degraded).toBe(true);
      expect(body.reason).toBe('index_partial');
      expect(body.downstream).toEqual([
        {
          symbol: 'rateLimit',
          callers: [
            { name: 'runNightly', file: 'src/jobs/nightly.ts', line: 7 },
            { name: 'publicRouter', file: 'src/routes/public.ts', line: 23 },
          ],
          endpoints_affected: ['GET /public'],
          crons_affected: ['0 * * * *'],
        },
      ]);
    } finally { await app.close(); }
  });

  it('passes the facade degraded reason through, and falls back to no_data when the facade gives none', async () => {
    const cases: { name: string; blast: Partial<BlastResult>; reason: string }[] = [
      { name: 'degraded-facade-reason', blast: { degraded: true, reason: 'index_partial' }, reason: 'index_partial' },
      { name: 'degraded-facade-no-reason', blast: { degraded: true, reason: undefined }, reason: 'no_data' },
    ];
    for (const c of cases) {
      const pr = await seedPull(c.name, 'pr-head-sha');
      const { stub } = stubRepoIntel('indexed-sha', { blast: c.blast });
      const config = loadConfig({ ...process.env, NODE_ENV: 'test', REPO_INTEL_ENABLED: 'true' } as NodeJS.ProcessEnv);
      const app = await buildApp({ config, db: pg.handle.db, overrides: { secrets: new MockSecretsProvider(), repoIntel: stub } });
      try {
        const res = await app.inject({ method: 'GET', url: `/pulls/${pr.id}/blast` });
        expect(res.statusCode, c.name).toBe(200);
        const body = BlastRadius.parse(res.json());
        expect(body.degraded, c.name).toBe(true);
        expect(body.reason, c.name).toBe(c.reason);
      } finally { await app.close(); }
    }
  });

  it('answers 404 for a pull of another workspace and 422 for a malformed id without reading the index', async () => {
    const db = pg.handle.db;
    const [foreignWorkspace] = await db.insert(t.workspaces).values({ name: 'Foreign Blast' }).returning();
    const [foreignRepo] = await db.insert(t.repos).values({ workspaceId: foreignWorkspace!.id, owner: 'foreign', name: 'blast', fullName: 'foreign/blast' }).returning();
    const [foreignPr] = await db.insert(t.pullRequests).values({
      number: 9, title: 'Foreign', author: 'reviewer', branch: 'feature', base: 'main',
      headSha: 'head', baseSha: 'base', detailHeadSha: 'head', detailBaseSha: 'base',
      workspaceId: foreignWorkspace!.id, repoId: foreignRepo!.id,
    }).returning();
    await db.insert(t.prFiles).values([{ prId: foreignPr!.id, path: 'src/rate.ts', additions: 4, deletions: 2 }]);
    const { stub, blastCalls } = stubRepoIntel();
    const config = loadConfig({ ...process.env, NODE_ENV: 'test', REPO_INTEL_ENABLED: 'true' } as NodeJS.ProcessEnv);
    const app = await buildApp({ config, db, overrides: { secrets: new MockSecretsProvider(), repoIntel: stub } });
    try {
      expect((await app.inject({ method: 'GET', url: `/pulls/${foreignPr!.id}/blast` })).statusCode).toBe(404);
      expect((await app.inject({ method: 'GET', url: '/pulls/not-a-uuid/blast' })).statusCode).toBe(422);
      expect(blastCalls).toEqual([]);
    } finally { await app.close(); }
  });
});
