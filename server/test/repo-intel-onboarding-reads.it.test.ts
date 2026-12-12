/**
 * Onboarding tour — repo-intel facade reads (AC-29..AC-34 data reads).
 *
 * Rows are inserted straight into `file_rank`, `file_edges` and `file_facts`
 * for one repo, next to noise rows of another repo, so each read proves it is
 * scoped to its repo. The flag-off cases reuse the same data.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { startPg, dockerAvailable, type PgFixture } from './helpers/pg.js';
import { seed } from '../src/db/seed.js';
import * as t from '../src/db/schema.js';
import { RepoIntelService } from '../src/modules/repo-intel/service.js';
import type { Container } from '../src/platform/container.js';

const hasDocker = await dockerAvailable();
const d = hasDocker ? describe : describe.skip;

d('repo-intel facade: reads for the onboarding tour', () => {
  let pg: PgFixture;
  let repoId: string;
  let otherRepoId: string;
  let on: RepoIntelService;
  let off: RepoIntelService;

  beforeAll(async () => {
    pg = await startPg();
    await seed(pg.handle.db);
    const db = pg.handle.db;
    const [ws] = await db.select().from(t.workspaces);
    const [a] = await db
      .insert(t.repos)
      .values({ workspaceId: ws!.id, owner: 'acme', name: 'tour', fullName: 'acme/tour' })
      .returning();
    const [b] = await db
      .insert(t.repos)
      .values({ workspaceId: ws!.id, owner: 'acme', name: 'noise', fullName: 'acme/noise' })
      .returning();
    repoId = a!.id;
    otherRepoId = b!.id;

    const rank = (id: string, filePath: string, r: number) => ({
      repoId: id,
      filePath,
      pagerank: r,
      hotness: 0,
      rank: r,
      percentile: 50,
    });
    await db.insert(t.fileRank).values([
      rank(repoId, 'src/b.ts', 0.2),
      rank(repoId, 'src/z.ts', 0.5),
      rank(repoId, 'src/a.ts', 0.5),
      rank(repoId, 'src/top.ts', 0.9),
      rank(otherRepoId, 'noise/x.ts', 0.99),
    ]);
    await db.insert(t.fileEdges).values([
      { repoId, fromFile: 'src/top.ts', toFile: 'src/a.ts' },
      { repoId, fromFile: 'src/a.ts', toFile: 'src/b.ts' },
      { repoId: otherRepoId, fromFile: 'noise/x.ts', toFile: 'noise/y.ts' },
    ]);
    await db.insert(t.fileFacts).values([
      { repoId, filePath: 'src/top.ts', endpoints: ['GET /health'], crons: [] },
      { repoId, filePath: 'src/cron.ts', endpoints: [], crons: ['0 * * * *'] },
      { repoId, filePath: 'src/api.ts', endpoints: ['GET /a', 'POST /b'], crons: ['5 * * * *'] },
      { repoId: otherRepoId, filePath: 'noise/api.ts', endpoints: ['GET /n'], crons: [] },
    ]);

    const container = (flag: boolean) =>
      ({ config: { repoIntelEnabled: flag }, db }) as unknown as Container;
    on = new RepoIntelService(container(true));
    off = new RepoIntelService(container(false));
  });
  afterAll(async () => {
    await pg?.stop();
  });

  it('getRankedFiles: this repo only, rank desc, ties by path asc', async () => {
    const rows = await on.getRankedFiles(repoId);
    expect(rows).toEqual([
      { path: 'src/top.ts', rank: 0.9 },
      { path: 'src/a.ts', rank: 0.5 },
      { path: 'src/z.ts', rank: 0.5 },
      { path: 'src/b.ts', rank: 0.2 },
    ]);
  });

  it('getImportEdges: this repo only, as { from, to }', async () => {
    const rows = await on.getImportEdges(repoId);
    expect(rows).toHaveLength(2);
    expect(rows).toEqual(
      expect.arrayContaining([
        { from: 'src/top.ts', to: 'src/a.ts' },
        { from: 'src/a.ts', to: 'src/b.ts' },
      ]),
    );
  });

  it('getEndpointFiles: only files with an endpoint (cron-only rows excluded), this repo only', async () => {
    const rows = await on.getEndpointFiles(repoId);
    expect([...rows].sort((x, y) => x.path.localeCompare(y.path))).toEqual([
      { path: 'src/api.ts', endpoints: ['GET /a', 'POST /b'] },
      { path: 'src/top.ts', endpoints: ['GET /health'] },
    ]);
  });

  it('each read returns [] when REPO_INTEL_ENABLED is off', async () => {
    await expect(off.getRankedFiles(repoId)).resolves.toEqual([]);
    await expect(off.getImportEdges(repoId)).resolves.toEqual([]);
    await expect(off.getEndpointFiles(repoId)).resolves.toEqual([]);
  });
});
