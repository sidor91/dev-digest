import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OnboardingTour } from '@devdigest/shared';
import * as t from '../src/db/schema.js';
import type { StoredTour } from '../src/modules/onboarding/application/ports.js';
import { DrizzleTourStore } from '../src/modules/onboarding/infrastructure/tour-store.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';

/**
 * T6 tour store (AC-14; spec edge case "the repository is removed during a
 * generation"): one tour per repository, replaced in one statement, never
 * written for a removed repository, and parsed with the shared contract on read.
 */

const suite = (await dockerAvailable()) ? describe : describe.skip;

const tour = (overrides: Partial<StoredTour> = {}): StoredTour => ({
  commit_sha: 'c'.repeat(40),
  files_indexed: 42,
  generated_at: '2026-12-07T10:00:00.000Z',
  model: 'openai/gpt-4.1-mini',
  tokens_in: 1200,
  tokens_out: 340,
  cost_usd: 0.0042,
  architecture: { summary_md: '**api** serves routes.', diagram: 'flowchart LR\n  A --> B' },
  critical_paths: [{ path: 'src/server.ts', importers: 3, reason: 'Builds the app.' }],
  run_steps: [{ folder: '', command: 'pnpm install', note: null, source_path: 'package.json' }],
  reading_path: [{ path: 'src/server.ts', reason: null }],
  first_tasks: [{ path: 'src/server.ts', line: 1, marker: 'TODO', text: 'TODO: add graceful shutdown' }],
  ...overrides,
});

suite('onboarding tour store', () => {
  let pg: PgFixture;
  let workspaceId: string;
  let otherWorkspaceId: string;
  let repoId: string;

  beforeAll(async () => {
    pg = await startPg();
    const db = pg.handle.db;
    const workspace = async (name: string) => (await db.insert(t.workspaces).values({ name }).returning())[0]!.id;
    workspaceId = await workspace('tour');
    otherWorkspaceId = await workspace('other');
    const [repo] = await db
      .insert(t.repos)
      .values({ workspaceId, owner: 'acme', name: 'api', fullName: 'acme/api', clonePath: '/clones/acme/api' })
      .returning();
    repoId = repo!.id;
  });

  afterAll(async () => {
    await pg?.stop();
  });

  const store = () => new DrizzleTourStore(pg.handle.db);
  const rowsFor = (id: string) => pg.handle.db.select().from(t.onboarding).where(eq(t.onboarding.repoId, id));

  it('finds a repository only in its own workspace', async () => {
    expect(await store().findRepo(workspaceId, repoId)).toEqual({
      owner: 'acme',
      name: 'api',
      fullName: 'acme/api',
      clonePath: '/clones/acme/api',
    });
    expect(await store().findRepo(otherWorkspaceId, repoId)).toBeUndefined();
    expect(await store().findRepo(workspaceId, '00000000-0000-4000-8000-000000000000')).toBeUndefined();
  });

  it('reads null before any tour is stored', async () => {
    expect(await store().read(repoId)).toBeNull();
  });

  it('stores a tour with its header columns and reads back a valid OnboardingTour', async () => {
    const written = await store().replace(repoId, tour({ cost_usd: null }));

    expect(written).toBe(true);
    const read = await store().read(repoId);
    expect(read).toEqual(tour({ cost_usd: null }));
    expect(OnboardingTour.safeParse(read).success).toBe(true);
    const [row] = await rowsFor(repoId);
    expect(row).toMatchObject({ commitSha: 'c'.repeat(40), filesIndexed: 42, tokensIn: 1200, costUsd: null });
  });

  it('replaces the stored tour, keeping one row per repository', async () => {
    const next = tour({ commit_sha: 'd'.repeat(40), model: 'anthropic/claude', generated_at: '2026-12-08T09:30:00.000Z' });

    expect(await store().replace(repoId, next)).toBe(true);

    expect(await rowsFor(repoId)).toHaveLength(1);
    expect(await store().read(repoId)).toEqual(next);
  });

  it('writes nothing and returns false when the repository was removed', async () => {
    const [gone] = await pg.handle.db
      .insert(t.repos)
      .values({ workspaceId, owner: 'acme', name: 'gone', fullName: 'acme/gone' })
      .returning();
    await pg.handle.db.delete(t.repos).where(eq(t.repos.id, gone!.id));

    expect(await store().replace(gone!.id, tour())).toBe(false);
    expect(await rowsFor(gone!.id)).toHaveLength(0);
  });

  it('reads a stored row that does not match the contract as null and reports it', async () => {
    const [broken] = await pg.handle.db
      .insert(t.repos)
      .values({ workspaceId, owner: 'acme', name: 'broken', fullName: 'acme/broken' })
      .returning();
    await pg.handle.db.insert(t.onboarding).values({
      repoId: broken!.id,
      commitSha: 'e'.repeat(40),
      filesIndexed: 1,
      model: 'old',
      tokensIn: 0,
      tokensOut: 0,
      json: { sections: ['free-form prototype output'] },
    });
    const invalid: string[] = [];

    const read = await new DrizzleTourStore(pg.handle.db, { onInvalidRow: (id) => invalid.push(id) }).read(broken!.id);

    expect(read).toBeNull();
    expect(invalid).toEqual([broken!.id]);
  });
});
