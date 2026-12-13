import type { FastifyInstance } from 'fastify';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { EvalCase, EvalCaseListItem, type EvalCaseInput } from '@devdigest/shared';
import { buildApp } from '../src/app.js';
import { MockGitClient, MockGitHubClient, MockSecretsProvider } from '../src/adapters/mocks.js';
import * as t from '../src/db/schema.js';
import { seed } from '../src/db/seed.js';
import type { CaseExpectation } from '../src/modules/eval/domain/case-rules.js';
import { loadConfig } from '../src/platform/config.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';

/**
 * T6 eval case management (SPEC-2026-12-13-eval-pipeline, AC-10..AC-15,
 * AC-18, AC-19): the case routes through `buildApp` over real Postgres. No
 * model, GitHub or Git call is made.
 */

const suite = (await dockerAvailable()) ? describe : describe.skip;

const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

/** `src/a.ts` with one hunk covering new-side lines 10 to 12. */
const DIFF = [
  'diff --git a/src/a.ts b/src/a.ts',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -10,2 +10,3 @@',
  ' const a = 1;',
  '+const token = "sk-fake-0000";',
  ' const b = 2;',
].join('\n');

/**
 * A save body. Its rows are typed by the domain: the contract's inferred
 * expectation type keeps only the line fields (`withOrderedLines` in
 * `contracts/eval.ts`), although the schema accepts every field.
 */
type CaseBody = Omit<EvalCaseInput, 'expectations'> & { expectations: CaseExpectation[] };

function caseInput(overrides: Partial<CaseBody> = {}): CaseBody {
  return {
    name: 'Hard-coded token',
    input_diff: DIFF,
    pr_title: 'Add the payments client',
    pr_description: 'Adds a client for the payments API.',
    expectations: [
      { kind: 'must_find', file: 'src/a.ts', start_line: 11, end_line: 11, severity: 'CRITICAL', category: 'security', title: 'Secret in code' },
    ],
    expect_no_findings: false,
    notes: 'Seeded from a real review.',
    ...overrides,
  };
}

suite('eval case routes', () => {
  let pg: PgFixture;
  let app: FastifyInstance;
  let workspaceId: string;
  let foreignWorkspaceId: string;
  let agentCount = 0;

  const db = () => pg.handle.db;

  const insertAgent = async (workspace = workspaceId) => {
    agentCount += 1;
    const [row] = await db()
      .insert(t.agents)
      .values({
        workspaceId: workspace,
        name: `Eval Reviewer ${agentCount}`,
        provider: 'openrouter',
        model: 'deepseek/deepseek-v4-flash',
        systemPrompt: 'Find security issues.',
      })
      .returning();
    return row!.id;
  };

  const create = (agentId: string, body: unknown = caseInput()) =>
    app.inject({ method: 'POST', url: `/agents/${agentId}/eval-cases`, payload: body as object });
  const list = (agentId: string) => app.inject({ method: 'GET', url: `/agents/${agentId}/eval-cases` });
  const read = (caseId: string) => app.inject({ method: 'GET', url: `/eval-cases/${caseId}` });

  beforeAll(async () => {
    pg = await startPg();
    ({ workspaceId } = await seed(db()));
    const [foreign] = await db().insert(t.workspaces).values({ name: 'eval-cases-foreign' }).returning();
    foreignWorkspaceId = foreign!.id;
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

  it('creates a case for an agent, reads it back and lists it as not run (AC-10, AC-18)', async () => {
    const agentId = await insertAgent();
    const input = caseInput();

    const created = await create(agentId, input);
    // A valid case is saved for the agent and returned with 201.
    expect(created.statusCode, created.body).toBe(201);
    const saved = EvalCase.parse(created.json());
    // The saved case holds the submitted content, belongs to the agent and has no source finding.
    expect(saved).toEqual({
      ...input,
      id: expect.any(String),
      agent_id: agentId,
      source_finding_id: null,
      source: null,
      created_at: expect.any(String),
      updated_at: expect.any(String),
    });

    const opened = await read(saved.id);
    // Opening the saved case shows its stored diff, PR meta, expectations, switch and notes.
    expect(opened.statusCode, opened.body).toBe(200);
    expect(EvalCase.parse(opened.json())).toEqual(saved);

    const listed = await list(agentId);
    // The agent's case list holds the case, not yet run.
    expect(listed.statusCode, listed.body).toBe(200);
    expect(listed.json().map((item: unknown) => EvalCaseListItem.parse(item))).toEqual([
      { ...saved, latest_result: 'not_run' },
    ]);
  });

  /** The `details` of a 422 body as `[instancePath, keyword]` pairs. */
  const reasons = (body: { error: { code: string; details: { instancePath: string; keyword: string }[] } }) =>
    body.error.details.map((detail) => [detail.instancePath, detail.keyword]);

  it.each([
    [
      'a diff with no file and hunk (AC-11)',
      caseInput({ input_diff: 'not a diff' }),
      [['/input_diff', 'diff_unparseable'], ['/expectations/0/file', 'file_not_in_diff']],
    ],
    [
      'no expectation with "Expect no findings" off (AC-12)',
      caseInput({ expectations: [], expect_no_findings: false }),
      [['/expectations', 'no_expectations']],
    ],
    [
      '"Expect no findings" on with an expectation (AC-12)',
      caseInput({ expect_no_findings: true }),
      [['/expect_no_findings', 'expectations_with_no_findings']],
    ],
    [
      'a row whose file is not in the diff and a row outside the hunks (AC-13)',
      caseInput({
        expectations: [
          { kind: 'must_find', file: 'src/a.ts', start_line: 11, end_line: 11 },
          { kind: 'must_find', file: 'src/b.ts', start_line: 1, end_line: 1 },
          { kind: 'must_not_flag', file: 'src/a.ts', start_line: 20, end_line: 30 },
        ],
      }),
      [['/expectations/1/file', 'file_not_in_diff'], ['/expectations/2', 'lines_outside_hunks']],
    ],
    [
      'a start line below 1 (AC-13)',
      caseInput({ expectations: [{ kind: 'must_find', file: 'src/a.ts', start_line: 0, end_line: 11 }] }),
      [['/expectations/0/start_line', 'too_small']],
    ],
    [
      'an end line below its start line (AC-13)',
      caseInput({ expectations: [{ kind: 'must_find', file: 'src/a.ts', start_line: 12, end_line: 11 }] }),
      [['/expectations/0/end_line', 'custom']],
    ],
    [
      'overlapping must_find and must_not_flag rows of one file (AC-14)',
      caseInput({
        expectations: [
          { kind: 'must_find', file: 'src/a.ts', start_line: 10, end_line: 11 },
          { kind: 'must_not_flag', file: 'src/a.ts', start_line: 11, end_line: 12 },
        ],
      }),
      [['/expectations/0', 'conflicting_expectations'], ['/expectations/1', 'conflicting_expectations']],
    ],
  ])('rejects %s with 422 and its reasons, and stores nothing', async (_label, body, expected) => {
    const agentId = await insertAgent();

    const res = await create(agentId, body);
    // The save is rejected with 422 and a reason per field or row.
    expect(res.statusCode, res.body).toBe(422);
    expect({ code: res.json().error.code, reasons: reasons(res.json()) }).toEqual({
      code: 'validation_error',
      reasons: expected,
    });
    // A rejected save stores no case.
    expect((await list(agentId)).json()).toEqual([]);
  });

  it('names the other row of each overlapping pair (AC-14)', async () => {
    const agentId = await insertAgent();
    const body = caseInput({
      expectations: [
        { kind: 'must_find', file: 'src/a.ts', start_line: 10, end_line: 11 },
        { kind: 'must_not_flag', file: 'src/a.ts', start_line: 11, end_line: 12 },
      ],
    });

    const res = await create(agentId, body);
    // Each of the two rows points at the other one.
    expect(res.json().error.details.map((detail: { params: unknown }) => detail.params)).toEqual([
      { conflicts_with: 1 },
      { conflicts_with: 0 },
    ]);
  });

  const update = (caseId: string, body: unknown) =>
    app.inject({ method: 'PUT', url: `/eval-cases/${caseId}`, payload: body as object });

  it('rejects a second case of the agent whose name differs only in letter case with 409 (AC-15)', async () => {
    const agentId = await insertAgent();
    const first = EvalCase.parse((await create(agentId, caseInput({ name: 'Hard-coded token' }))).json());

    const duplicate = await create(agentId, caseInput({ name: 'HARD-CODED Token' }));
    // A name already used by the agent, compared without letter case, is refused with 409 name_taken.
    expect(duplicate.statusCode, duplicate.body).toBe(409);
    expect(duplicate.json().error).toMatchObject({
      code: 'name_taken',
      message: 'A case with this name already exists for this agent',
    });
    // The agent keeps only its first case.
    expect((await list(agentId)).json().map((item: { id: string }) => item.id)).toEqual([first.id]);

    const otherAgent = await insertAgent();
    // Another agent may use the same name.
    expect((await create(otherAgent, caseInput({ name: 'Hard-coded token' }))).statusCode).toBe(201);
  });

  it('saves edits to every field of a case and shows them when it is opened again (AC-18)', async () => {
    const agentId = await insertAgent();
    const saved = EvalCase.parse((await create(agentId, caseInput())).json());
    const edited = caseInput({
      name: 'Token in config',
      input_diff: DIFF.replaceAll('src/a.ts', 'src/config.ts'),
      pr_title: 'Move the token',
      pr_description: 'Moves the token into config.',
      expectations: [{ kind: 'must_not_flag', file: 'src/config.ts', start_line: 10, end_line: 12 }],
      notes: null,
    });

    const res = await update(saved.id, edited);
    // The edit is saved and returned.
    expect(res.statusCode, res.body).toBe(200);
    const updated = EvalCase.parse(res.json());
    // The case keeps its id, agent and creation time and holds the edited content.
    expect(updated).toEqual({
      ...edited,
      id: saved.id,
      agent_id: agentId,
      source_finding_id: null,
      source: null,
      created_at: saved.created_at,
      updated_at: expect.any(String),
    });
    // Opening the case again shows the edits.
    expect(EvalCase.parse((await read(saved.id)).json())).toEqual(updated);
  });

  it('lets a case keep its own name in another letter case but not take another case\'s name (AC-15)', async () => {
    const agentId = await insertAgent();
    const first = EvalCase.parse((await create(agentId, caseInput({ name: 'First case' }))).json());
    const second = EvalCase.parse((await create(agentId, caseInput({ name: 'Second case' }))).json());

    const renamed = await update(first.id, caseInput({ name: 'FIRST CASE' }));
    // A case may change the letter case of its own name.
    expect(renamed.statusCode, renamed.body).toBe(200);

    const taken = await update(second.id, caseInput({ name: 'first case', notes: 'changed' }));
    // Taking another case's name is refused with 409 name_taken.
    expect(taken.statusCode, taken.body).toBe(409);
    expect(taken.json().error.code).toBe('name_taken');
    // The refused edit changes nothing.
    expect(EvalCase.parse((await read(second.id)).json())).toEqual(second);
  });

  it('rejects an invalid edit with 422 and leaves the case unchanged (AC-12)', async () => {
    const agentId = await insertAgent();
    const saved = EvalCase.parse((await create(agentId, caseInput())).json());

    const res = await update(saved.id, caseInput({ expectations: [], notes: 'changed' }));
    // An edit that breaks a case rule is rejected with its reason.
    expect(res.statusCode, res.body).toBe(422);
    expect(reasons(res.json())).toEqual([['/expectations', 'no_expectations']]);
    // The stored case is unchanged.
    expect(EvalCase.parse((await read(saved.id)).json())).toEqual(saved);
  });

  const remove = (caseId: string) => app.inject({ method: 'DELETE', url: `/eval-cases/${caseId}` });

  it('removes a deleted case from the agent\'s list and keeps the run results that used it (AC-19)', async () => {
    const agentId = await insertAgent();
    const kept = EvalCase.parse((await create(agentId, caseInput({ name: 'Kept case' }))).json());
    const deleted = EvalCase.parse((await create(agentId, caseInput({ name: 'Deleted case' }))).json());
    const [run] = await db()
      .insert(t.evalRuns)
      .values({
        workspaceId,
        agentId,
        status: 'succeeded',
        datasetNumber: 1,
        datasetFingerprint: 'f1',
        caseCount: 2,
        scoringRuleVersion: 'file-line-overlap/1',
        config: { agent_version: 1, provider: 'openrouter', model: 'm', system_prompt: 'p', strategy: 'single-pass', skills: [] },
        cases: [{ id: kept.id }, { id: deleted.id }],
      })
      .returning();
    await db().insert(t.evalRunResults).values({
      runId: run!.id,
      caseId: deleted.id,
      caseName: deleted.name,
      trial: 1,
      status: 'scored',
      expectations: [],
      keptFindings: [],
      droppedFindings: [],
      pass: true,
      durationMs: 10,
    });

    const res = await remove(deleted.id);
    // The deletion is confirmed.
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    // The agent's case list no longer holds the case.
    expect((await list(agentId)).json().map((item: { id: string }) => item.id)).toEqual([kept.id]);
    // The deleted case can no longer be opened.
    expect((await read(deleted.id)).statusCode).toBe(404);
    // The run keeps its stored result for the deleted case.
    const results = await db().select().from(t.evalRunResults).where(eq(t.evalRunResults.runId, run!.id));
    expect(results.map((row) => [row.caseId, row.caseName])).toEqual([[deleted.id, 'Deleted case']]);
  });

  it('answers 404 for an agent or case of another workspace or none, and leaves the foreign case as it was', async () => {
    const foreignAgent = await insertAgent(foreignWorkspaceId);
    const [foreignCase] = await db()
      .insert(t.evalCases)
      .values({
        workspaceId: foreignWorkspaceId,
        agentId: foreignAgent,
        name: 'Foreign case',
        inputDiff: DIFF,
        prTitle: 'Foreign',
        prDescription: '',
        expectations: [{ kind: 'must_find', file: 'src/a.ts', start_line: 11, end_line: 11 }],
      })
      .returning();
    const body = caseInput({ name: 'Taken over' });

    const statuses = {
      listForeignAgent: (await list(foreignAgent)).statusCode,
      listUnknownAgent: (await list(UNKNOWN_ID)).statusCode,
      createForForeignAgent: (await create(foreignAgent, body)).statusCode,
      createForUnknownAgent: (await create(UNKNOWN_ID, body)).statusCode,
      readForeignCase: (await read(foreignCase!.id)).statusCode,
      readUnknownCase: (await read(UNKNOWN_ID)).statusCode,
      updateForeignCase: (await update(foreignCase!.id, body)).statusCode,
      updateUnknownCase: (await update(UNKNOWN_ID, body)).statusCode,
      deleteForeignCase: (await remove(foreignCase!.id)).statusCode,
      deleteUnknownCase: (await remove(UNKNOWN_ID)).statusCode,
    };
    // Every case route answers 404 for an agent or case outside the caller's workspace.
    expect(statuses).toEqual({
      listForeignAgent: 404,
      listUnknownAgent: 404,
      createForForeignAgent: 404,
      createForUnknownAgent: 404,
      readForeignCase: 404,
      readUnknownCase: 404,
      updateForeignCase: 404,
      updateUnknownCase: 404,
      deleteForeignCase: 404,
      deleteUnknownCase: 404,
    });
    // The foreign agent's case is neither changed nor deleted, and gets no new sibling.
    const foreignRows = await db().select().from(t.evalCases).where(eq(t.evalCases.agentId, foreignAgent));
    expect(foreignRows.map((row) => [row.id, row.name, row.updatedAt.toISOString()])).toEqual([
      [foreignCase!.id, 'Foreign case', foreignCase!.updatedAt.toISOString()],
    ]);
  });

  it('answers 404 for an invalid body sent to a foreign case, without judging it', async () => {
    const foreignAgent = await insertAgent(foreignWorkspaceId);
    const [foreignCase] = await db()
      .insert(t.evalCases)
      .values({
        workspaceId: foreignWorkspaceId,
        agentId: foreignAgent,
        name: 'Foreign case',
        inputDiff: DIFF,
        prTitle: 'Foreign',
        prDescription: '',
        expectations: [],
        expectNoFindings: true,
      })
      .returning();
    const invalid = caseInput({ expectations: [] });

    // A rule-breaking body for another workspace's agent or case still answers 404, so nothing about it leaks.
    expect([(await create(foreignAgent, invalid)).statusCode, (await update(foreignCase!.id, invalid)).statusCode]).toEqual([
      404, 404,
    ]);
  });

  describe('when the database fails a save for an unexpected reason', () => {
    const SECRET = 'sk-live-do-not-print';
    const secretDiff = DIFF.replace('sk-fake-0000', SECRET);

    beforeAll(async () => {
      await db().execute(sql`
        create function eval_cases_fail_write() returns trigger language plpgsql as $$
        begin
          if new.name = 'Trigger a failure' then raise exception 'forced failure'; end if;
          return new;
        end $$
      `);
      await db().execute(sql`
        create trigger eval_cases_fail_write before insert or update on eval_cases
        for each row execute function eval_cases_fail_write()
      `);
    });

    afterAll(async () => {
      await db().execute(sql`drop trigger eval_cases_fail_write on eval_cases`);
      await db().execute(sql`drop function eval_cases_fail_write()`);
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    /**
     * The spied log arguments as the logger would write them: Fastify's default
     * `req` serializer keeps the method and URL of a request object, not its
     * body, and an error is written with its message, stack and cause.
     */
    const serializeLogged = (logged: unknown[]) =>
      JSON.stringify(logged, (key, value) => {
        if (key === 'req' && value && typeof value === 'object' && 'method' in value) {
          const req = value as { method: string; url: string };
          return { method: req.method, url: req.url };
        }
        if (value instanceof Error) {
          return { message: value.message, stack: value.stack, cause: String((value as { cause?: unknown }).cause) };
        }
        return value;
      });

    it('answers 500 without the case diff in the body or the log, for a create and an edit', async () => {
      const agentId = await insertAgent();
      const saved = EvalCase.parse((await create(agentId, caseInput({ name: 'Saved before' }))).json());
      const logged: unknown[] = [];
      for (const level of ['error', 'warn', 'info'] as const) {
        vi.spyOn(app.log, level).mockImplementation((...args: unknown[]) => {
          logged.push(args);
        });
      }
      const failing = caseInput({ name: 'Trigger a failure', input_diff: secretDiff });

      const responses = [await create(agentId, failing), await update(saved.id, failing)];
      // An unexpected storage failure is an internal error.
      expect(responses.map((res) => res.statusCode)).toEqual([500, 500]);
      // The case diff, which may hold a real secret, is not sent back.
      expect(responses.map((res) => res.body.includes(SECRET))).toEqual([false, false]);
      // The case diff is not written to the log.
      expect(serializeLogged(logged)).not.toContain(SECRET);
    });
  });
});
