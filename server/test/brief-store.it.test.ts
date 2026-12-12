import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrBrief } from '../src/vendor/shared/contracts/brief.js';
import * as t from '../src/db/schema.js';
import type { StoredBrief } from '../src/modules/brief/application/ports.js';
import { DrizzleBriefStore } from '../src/modules/brief/infrastructure/brief-store.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';

/**
 * T5 brief store (AC-11 storage, AC-22 lookup; plan D2): one brief per pull
 * request in `pr_brief.json`, replaced in one statement, never written for a
 * removed pull request, parsed with the shared contract on read, and looked up
 * only inside the caller's workspace.
 */

const suite = (await dockerAvailable()) ? describe : describe.skip;

const HEAD = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';

const brief = (overrides: Partial<StoredBrief> = {}): StoredBrief => ({
  summary: 'Adds a retry around payment calls.',
  risks: {
    risks: [
      {
        kind: 'reliability',
        title: 'Retries can double charge',
        explanation: 'The retry has no idempotency key.',
        severity: 'high',
        file_refs: ['src/pay.ts'],
      },
    ],
  },
  review_focus: [{ file: 'src/pay.ts', line: 12, reason: 'The retry loop starts here.' }],
  intent: { intent: 'Retry failed payment calls.', in_scope: ['payments'], out_of_scope: [] },
  blast: {
    changed_symbols: [{ name: 'pay', file: 'src/pay.ts', kind: 'function' }],
    downstream: [
      {
        symbol: 'pay',
        callers: [{ name: 'checkout', file: 'src/checkout.ts', line: 7 }],
        endpoints_affected: ['POST /pay'],
        crons_affected: [],
      },
    ],
    summary: '1 symbol · 1 caller',
    degraded: true,
    reason: 'index_partial',
    link_sha: HEAD,
  },
  history: { history: [] },
  inputs: {
    used: [
      { input: 'intent', cut: false },
      { input: 'diff_stats', cut: true },
      { input: 'document:docs/a.md', cut: false },
    ],
    missing: [
      { input: 'blast_radius', reason: 'degraded:index_partial' },
      { input: 'linked_issue', reason: 'none' },
      { input: 'document:docs/b.md', reason: 'unavailable' },
    ],
  },
  head_sha: HEAD,
  generated_at: '2026-12-08T10:00:00.000Z',
  model: 'openai/gpt-4.1-mini',
  tokens_in: 8200,
  tokens_out: 1300,
  cost_usd: 0.014,
  ...overrides,
});

suite('PR brief store', () => {
  let pg: PgFixture;
  let workspaceId: string;
  let otherWorkspaceId: string;
  let repoId: string;
  let prId: string;
  let number = 100;

  const createPull = async () => {
    const [pr] = await pg.handle.db
      .insert(t.pullRequests)
      .values({
        workspaceId,
        repoId,
        number: ++number,
        title: 'Retry payment calls',
        author: 'dev',
        branch: 'feature/retry',
        base: 'main',
        headSha: HEAD,
      })
      .returning();
    return pr!.id;
  };

  beforeAll(async () => {
    pg = await startPg();
    const db = pg.handle.db;
    const workspace = async (name: string) => (await db.insert(t.workspaces).values({ name }).returning())[0]!.id;
    workspaceId = await workspace('brief');
    otherWorkspaceId = await workspace('other');
    const [repo] = await db
      .insert(t.repos)
      .values({ workspaceId, owner: 'acme', name: 'payments-api', fullName: 'acme/payments-api' })
      .returning();
    repoId = repo!.id;
    prId = await createPull();
  });

  afterAll(async () => {
    await pg?.stop();
  });

  const store = () => new DrizzleBriefStore(pg.handle.db);
  const rowsFor = (id: string) => pg.handle.db.select().from(t.prBrief).where(eq(t.prBrief.prId, id));

  it('finds a pull request with its repository, number and head only in its own workspace (AC-22)', async () => {
    expect(await store().findPull(workspaceId, prId)).toEqual({
      id: prId,
      repoId,
      owner: 'acme',
      name: 'payments-api',
      number,
      headSha: HEAD,
    });
    expect(await store().findPull(otherWorkspaceId, prId)).toBeUndefined();
    expect(await store().findPull(workspaceId, '00000000-0000-4000-8000-000000000000')).toBeUndefined();
  });

  it('reads null before any brief is stored', async () => {
    expect(await store().read(prId)).toBeNull();
  });

  it('stores a brief and reads back a valid PrBrief with head, time, model, tokens and cost (AC-11)', async () => {
    expect(await store().replace(prId, brief())).toBe(true);

    const read = await store().read(prId);
    expect(read).toEqual(brief());
    expect(PrBrief.safeParse(read).success).toBe(true);
  });

  it('stores a brief without a cost as cost null', async () => {
    expect(await store().replace(prId, brief({ cost_usd: null }))).toBe(true);

    expect((await store().read(prId))?.cost_usd).toBeNull();
  });

  it('replaces the stored brief, keeping one row per pull request (AC-11)', async () => {
    const next = brief({ head_sha: 'f'.repeat(40), model: 'anthropic/claude', summary: 'Second brief.' });

    expect(await store().replace(prId, brief())).toBe(true);
    expect(await store().replace(prId, next)).toBe(true);

    expect(await rowsFor(prId)).toHaveLength(1);
    expect(await store().read(prId)).toEqual(next);
  });

  it('writes nothing and returns false when the pull request was removed', async () => {
    const gone = await createPull();
    await pg.handle.db.delete(t.pullRequests).where(eq(t.pullRequests.id, gone));

    expect(await store().replace(gone, brief())).toBe(false);
    expect(await rowsFor(gone)).toHaveLength(0);
  });

  it('writes nothing and returns false when the pull request is removed while the statement runs', async () => {
    const gone = await createPull();
    // The trigger deletes the pull request as the brief row is inserted, so the
    // foreign key check fails inside the statement (plan D2).
    await pg.handle.db.execute(sql.raw(`
      create function brief_test_delete_pull() returns trigger language plpgsql as $$
      begin
        delete from pull_requests where id = new.pr_id;
        return new;
      end $$;
      create trigger brief_test_delete_pull before insert on pr_brief
        for each row when (new.pr_id = '${gone}') execute function brief_test_delete_pull();
    `));
    try {
      expect(await store().replace(gone, brief())).toBe(false);
      expect(await rowsFor(gone)).toHaveLength(0);
    } finally {
      await pg.handle.db.execute(sql.raw(`
        drop trigger brief_test_delete_pull on pr_brief;
        drop function brief_test_delete_pull();
      `));
    }
  });

  it('removes the stored brief with its pull request (foreign key with on delete cascade, plan A1)', async () => {
    const pull = await createPull();
    expect(await store().replace(pull, brief())).toBe(true);

    await pg.handle.db.delete(t.pullRequests).where(eq(t.pullRequests.id, pull));

    expect(await rowsFor(pull)).toHaveLength(0);
  });

  it('reads a stored row of an older shape as null and reports it', async () => {
    const pull = await createPull();
    const old = { ...brief() } as Record<string, unknown>;
    delete old.summary;
    delete old.review_focus;
    await pg.handle.db.insert(t.prBrief).values({ prId: pull, json: old });
    const invalid: string[] = [];

    const read = await new DrizzleBriefStore(pg.handle.db, { onInvalidRow: (id) => invalid.push(id) }).read(pull);

    expect(read).toBeNull();
    expect(invalid).toEqual([pull]);
  });
});
