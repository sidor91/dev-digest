import type { FastifyInstance } from 'fastify';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EvalCaseListItem } from '@devdigest/shared';
import { buildApp } from '../src/app.js';
import { parseUnifiedDiff } from '../src/adapters/git/diff-parser.js';
import { MockGitClient, MockGitHubClient, MockSecretsProvider } from '../src/adapters/mocks.js';
import * as t from '../src/db/schema.js';
import { seed } from '../src/db/seed.js';
import { SECURITY_EVAL_CASES } from '../src/db/seed-evals.js';
import { checkCase } from '../src/modules/eval/domain/case-rules.js';
import { loadConfig } from '../src/platform/config.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';

/**
 * T8 (SPEC-2026-12-13-eval-pipeline AC-68, AC-69): the default seed stores the
 * Security Reviewer eval case set, which the case routes serve, and a second
 * seed adds no copy. No model, GitHub or Git call is made.
 */

const suite = (await dockerAvailable()) ? describe : describe.skip;

suite('seeded Security Reviewer eval cases', () => {
  let pg: PgFixture;
  let app: FastifyInstance;
  let workspaceId: string;
  let agentId: string;

  const db = () => pg.handle.db;

  /** The Security Reviewer's cases as `GET /agents/:id/eval-cases` serves them. */
  const listCases = async () => {
    const res = await app.inject({ method: 'GET', url: `/agents/${agentId}/eval-cases` });
    expect(res.statusCode, res.body).toBe(200);
    return EvalCaseListItem.array().parse(res.json());
  };

  beforeAll(async () => {
    pg = await startPg();
    ({ workspaceId } = await seed(db()));
    const [agent] = await db()
      .select({ id: t.agents.id })
      .from(t.agents)
      .where(and(eq(t.agents.workspaceId, workspaceId), eq(t.agents.name, 'Security Reviewer')))
      .orderBy(asc(t.agents.createdAt));
    agentId = agent!.id;
    app = await buildApp({
      config: loadConfig({ ...process.env, NODE_ENV: 'test' } as NodeJS.ProcessEnv),
      db: db(),
      overrides: { git: new MockGitClient(), github: new MockGitHubClient(), secrets: new MockSecretsProvider() },
    });
  });

  afterAll(async () => {
    await app?.close();
    await pg?.stop();
  });

  it('creates at least 8 cases of the three kinds, each expectation touching a hunk (AC-68)', async () => {
    const cases = await listCases();

    // The default seed creates at least 8 eval cases for the seeded Security Reviewer.
    expect(cases.length).toBeGreaterThanOrEqual(8);
    // They include a must_find case, a must_not_flag case and an "Expect no findings" case.
    expect({
      mustFind: cases.some((item) => item.expectations.some((e) => e.kind === 'must_find')),
      mustNotFlag: cases.some((item) => item.expectations.some((e) => e.kind === 'must_not_flag')),
      expectNoFindings: cases.some((item) => item.expect_no_findings),
    }).toEqual({ mustFind: true, mustNotFlag: true, expectNoFindings: true });
    // Every stored expectation touches a hunk of its stored case diff.
    expect(cases.flatMap((item) => checkCase(item, parseUnifiedDiff(item.input_diff)))).toEqual([]);
  });

  it('creates no second copy of any seeded case when the seed runs again (AC-69)', async () => {
    const before = await listCases();

    await seed(db());

    const after = await listCases();
    // The second seed leaves exactly the same cases, under the same ids.
    expect(after.map((item) => item.id).sort()).toEqual(before.map((item) => item.id).sort());
  });

  it('keeps a user edit of a seeded case when the seed runs again (AC-69)', async () => {
    // The first seeded case; the next test uses the last one, so the two do not touch the same case.
    const seeded = (await listCases()).find((item) => item.name === SECURITY_EVAL_CASES[0]!.name);
    const { id, agent_id: _agent, source: _source, created_at: _created, updated_at: _updated, latest_result: _latest, ...content } = seeded!;
    const edited = { ...content, name: 'My renamed seeded case', notes: 'Edited by the user.' };
    const put = await app.inject({ method: 'PUT', url: `/eval-cases/${id}`, payload: edited });
    expect(put.statusCode, put.body).toBe(200);

    await seed(db());

    const cases = await listCases();
    // The seed finds the case by its seed key, not its name, so it neither overwrites the edit nor adds a copy.
    expect(cases.filter((item) => item.id === id)).toEqual([expect.objectContaining({ name: edited.name, notes: edited.notes })]);
    expect(cases.some((item) => item.name === seeded!.name)).toBe(false);
  });

  it('keeps a user case that holds a seeded case name and still seeds the rest', async () => {
    const victim = SECURITY_EVAL_CASES[SECURITY_EVAL_CASES.length - 1]!;
    const stored = (await listCases()).find((item) => item.name === victim.name)!;
    const removed = await app.inject({ method: 'DELETE', url: `/eval-cases/${stored.id}` });
    expect(removed.statusCode, removed.body).toBe(200);
    const { seed_key: _key, ...content } = victim;
    const created = await app.inject({
      method: 'POST',
      url: `/agents/${agentId}/eval-cases`,
      payload: { ...content, notes: 'Written by the user.' },
    });
    expect(created.statusCode, created.body).toBe(201);
    const countBefore = (await listCases()).length;

    // A name the user already took does not make the whole seed fail.
    await expect(seed(db())).resolves.toEqual({ workspaceId, userId: expect.any(String) });

    const cases = await listCases();
    // The user's case stays as written, and the seed adds no second case of that name.
    expect(cases.filter((item) => item.name === victim.name)).toEqual([
      expect.objectContaining({ id: created.json().id, notes: 'Written by the user.' }),
    ]);
    expect(cases).toHaveLength(countBefore);
  });
});
