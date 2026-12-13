import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as t from '../src/db/schema.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';

/**
 * T5 eval pipeline storage (SPEC-2026-12-13-eval-pipeline): migration 0023
 * reshapes `eval_cases` and `eval_runs` and adds `eval_run_results` and
 * `eval_dataset_versions`. The database itself enforces the run rules the
 * spec relies on (trial count, status, one active run per agent, case names
 * unique without letter case) and keeps run results when their case is gone.
 */

const suite = (await dockerAvailable()) ? describe : describe.skip;

suite('eval pipeline schema', () => {
  let pg: PgFixture;
  let workspaceId: string;

  beforeAll(async () => {
    pg = await startPg();
    const [workspace] = await pg.handle.db.insert(t.workspaces).values({ name: 'evals' }).returning();
    workspaceId = workspace!.id;
  });

  afterAll(async () => {
    await pg?.stop();
  });

  const db = () => pg.handle.db;

  let agentCount = 0;
  const agent = async () => {
    agentCount += 1;
    const [row] = await db()
      .insert(t.agents)
      .values({
        workspaceId,
        name: `Reviewer ${agentCount}`,
        provider: 'openrouter',
        model: 'deepseek/deepseek-v4-flash',
        systemPrompt: 'Find security issues.',
      })
      .returning();
    return row!.id;
  };

  const caseValues = (agentId: string, overrides: Partial<typeof t.evalCases.$inferInsert> = {}) => ({
    workspaceId,
    agentId,
    name: 'Hard-coded token',
    inputDiff: 'diff --git a/src/a.ts b/src/a.ts\n@@ -0,0 +1 @@\n+const token = "x";\n',
    prTitle: 'Add token',
    prDescription: 'Adds a client.',
    expectations: [{ kind: 'must_find', file: 'src/a.ts', start_line: 1, end_line: 1 }],
    ...overrides,
  });

  const runValues = (agentId: string, overrides: Partial<typeof t.evalRuns.$inferInsert> = {}) => ({
    workspaceId,
    agentId,
    datasetNumber: 1,
    datasetFingerprint: 'a1b2c3d4',
    caseCount: 1,
    scoringRuleVersion: 'file-line-overlap/1',
    config: { agent_version: 1, provider: 'openrouter', model: 'm', system_prompt: 'p', strategy: 'single-pass', skills: [] },
    cases: [],
    ...overrides,
  });

  it('stores a case, a run, its case-trial result and a dataset version for an agent', async () => {
    const agentId = await agent();
    const [stored] = await db().insert(t.evalCases).values(caseValues(agentId)).returning();
    const [run] = await db().insert(t.evalRuns).values(runValues(agentId, { cases: [{ id: stored!.id }] })).returning();
    await db().insert(t.evalRunResults).values({
      runId: run!.id,
      caseId: stored!.id,
      caseName: stored!.name,
      trial: 1,
      status: 'scored',
      expectations: [{ kind: 'must_find', file: 'src/a.ts', start_line: 1, end_line: 1, outcome: 'found' }],
      keptFindings: [],
      droppedFindings: [],
      pass: true,
      costUsd: 0.0004,
      durationMs: 1200,
    });
    await db().insert(t.evalDatasetVersions).values({ workspaceId, agentId, fingerprint: 'a1b2c3d4', number: 1 });

    // A new case starts without notes, source or seed key, with "Expect no findings" off.
    expect(stored).toMatchObject({
      agentId,
      expectNoFindings: false,
      notes: null,
      sourceFindingId: null,
      sourcePrId: null,
      seedKey: null,
    });
    // A new run is queued with no progress, no metrics, no cost and no finish time.
    expect(run).toMatchObject({
      status: 'queued',
      trials: 1,
      failureReason: null,
      recall: null,
      precision: null,
      groundingPassRate: null,
      invalidCitations: 0,
      caseTrialsPassed: 0,
      caseTrialsScored: 0,
      caseTrialsErrored: 0,
      progressDone: 0,
      progressTotal: 0,
      costUsd: null,
      costPartial: false,
      finishedAt: null,
      durationMs: null,
    });
    // The case-trial result and the dataset version are stored for the run and the agent.
    expect(await db().select().from(t.evalRunResults).where(eq(t.evalRunResults.runId, run!.id))).toHaveLength(1);
    expect(await db().select().from(t.evalDatasetVersions).where(eq(t.evalDatasetVersions.agentId, agentId))).toHaveLength(1);
  });

  it('rejects case expectations that are not a JSON array (CHECK violation 23514)', async () => {
    const agentId = await agent();
    const expectations = { kind: 'must_find' } as unknown as [];
    // Readers can rely on the stored expectations being a list.
    await expect(db().insert(t.evalCases).values(caseValues(agentId, { expectations }))).rejects.toMatchObject({
      cause: { code: '23514' },
    });
  });

  it.each([
    ['config', { config: [] }],
    ['cases', { cases: {} }],
  ])('rejects a run whose %s copy has the wrong JSON type (CHECK violation 23514)', async (_column, overrides) => {
    const agentId = await agent();
    // The copied configuration is an object and the copied cases are a list (AC-23, AC-44).
    await expect(db().insert(t.evalRuns).values(runValues(agentId, overrides))).rejects.toMatchObject({
      cause: { code: '23514' },
    });
  });

  it.each(['expectations', 'keptFindings', 'droppedFindings'] as const)(
    'rejects a case-trial whose %s is not a JSON array (CHECK violation 23514)',
    async (column) => {
      const agentId = await agent();
      const [run] = await db().insert(t.evalRuns).values(runValues(agentId)).returning();
      // Each per-case-trial list of AC-44 is stored as a JSON array.
      await expect(
        db()
          .insert(t.evalRunResults)
          .values({
            runId: run!.id,
            caseId: '00000000-0000-4000-8000-000000000003',
            caseName: 'Case',
            trial: 1,
            status: 'errored',
            expectations: [],
            keptFindings: [],
            droppedFindings: [],
            durationMs: 0,
            [column]: {},
          }),
      ).rejects.toMatchObject({ cause: { code: '23514' } });
    },
  );

  it.each([0, 6, -1])('rejects a run with %i trials (CHECK violation 23514)', async (trials) => {
    const agentId = await agent();
    // A trial count outside 1..5 is refused by the database (AC-23, AC-27).
    await expect(db().insert(t.evalRuns).values(runValues(agentId, { trials }))).rejects.toMatchObject({
      cause: { code: '23514' },
    });
  });

  it.each([1, 5])('accepts a run with %i trials', async (trials) => {
    const agentId = await agent();
    const [run] = await db().insert(t.evalRuns).values(runValues(agentId, { trials })).returning();
    // Both ends of the 1..5 trial range are stored.
    expect(run!.trials).toBe(trials);
  });

  it.each(['queued', 'running', 'succeeded', 'failed'] as const)('accepts the run status %s', async (status) => {
    const agentId = await agent();
    const [run] = await db().insert(t.evalRuns).values(runValues(agentId, { status })).returning();
    // Every run status of the spec is stored.
    expect(run!.status).toBe(status);
  });

  it('rejects a run status outside the spec (CHECK violation 23514)', async () => {
    const agentId = await agent();
    const status = 'done' as 'queued';
    // Drizzle's text enum narrows types only, so the database must refuse other values.
    await expect(db().insert(t.evalRuns).values(runValues(agentId, { status }))).rejects.toMatchObject({
      cause: { code: '23514' },
    });
  });

  it('rejects a case-trial status other than scored or errored (CHECK violation 23514)', async () => {
    const agentId = await agent();
    const [run] = await db().insert(t.evalRuns).values(runValues(agentId)).returning();
    const status = 'passed' as 'scored';
    // A case-trial is either scored or errored.
    await expect(
      db().insert(t.evalRunResults).values({
        runId: run!.id,
        caseId: '00000000-0000-4000-8000-000000000001',
        caseName: 'Case',
        trial: 1,
        status,
        expectations: [],
        keptFindings: [],
        droppedFindings: [],
        durationMs: 0,
      }),
    ).rejects.toMatchObject({ cause: { code: '23514' } });
  });

  it.each([
    ['queued', 'queued'],
    ['running', 'queued'],
    ['queued', 'running'],
  ] as const)('rejects a %s run next to a %s run of the same agent (unique violation 23505)', async (active, next) => {
    const agentId = await agent();
    await db().insert(t.evalRuns).values(runValues(agentId, { status: active }));
    // An agent has at most one queued or running run (AC-29).
    await expect(db().insert(t.evalRuns).values(runValues(agentId, { status: next }))).rejects.toMatchObject({
      cause: { code: '23505' },
    });
  });

  it('queues a new run once the earlier runs of the agent have finished', async () => {
    const agentId = await agent();
    await db().insert(t.evalRuns).values([
      runValues(agentId, { status: 'succeeded' }),
      runValues(agentId, { status: 'failed' }),
    ]);
    const [queued] = await db().insert(t.evalRuns).values(runValues(agentId)).returning();
    // Finished runs do not block a new run of the same agent.
    expect(queued!.status).toBe('queued');
  });

  it('lets runs of different agents be active at the same time', async () => {
    const first = await agent();
    const second = await agent();
    await db().insert(t.evalRuns).values(runValues(first, { status: 'running' }));
    const [other] = await db().insert(t.evalRuns).values(runValues(second, { status: 'running' })).returning();
    // Runs of different agents execute in parallel (AC-30).
    expect(other!.agentId).toBe(second);
  });

  it.each(['Hard-coded token', 'HARD-CODED TOKEN', 'hard-coded token'])(
    'rejects a second case named %s for the same agent (unique violation 23505)',
    async (name) => {
      const agentId = await agent();
      await db().insert(t.evalCases).values(caseValues(agentId, { name: 'Hard-coded Token' }));
      // Case names are unique per agent, compared without letter case (AC-15).
      await expect(db().insert(t.evalCases).values(caseValues(agentId, { name }))).rejects.toMatchObject({
        cause: { code: '23505' },
      });
    },
  );

  it('accepts the same case name for another agent', async () => {
    const first = await agent();
    const second = await agent();
    await db().insert(t.evalCases).values(caseValues(first));
    const [other] = await db().insert(t.evalCases).values(caseValues(second)).returning();
    // The name rule applies within one agent only.
    expect(other!.agentId).toBe(second);
  });

  it('rejects a seed key used twice for the same agent and allows many cases without one', async () => {
    const agentId = await agent();
    await db().insert(t.evalCases).values([
      caseValues(agentId, { name: 'Manual one' }),
      caseValues(agentId, { name: 'Manual two' }),
      caseValues(agentId, { name: 'Seeded', seedKey: 'security/hardcoded-token' }),
    ]);
    // A seeded case is found again by its seed key, so the key is unique per agent.
    await expect(
      db().insert(t.evalCases).values(caseValues(agentId, { name: 'Seeded again', seedKey: 'security/hardcoded-token' })),
    ).rejects.toMatchObject({ cause: { code: '23505' } });
  });

  it.each([
    ['the same fingerprint under a new number', { fingerprint: 'f1', number: 2 }],
    ['a new fingerprint under the same number', { fingerprint: 'f2', number: 1 }],
  ])('rejects %s for one agent (unique violation 23505)', async (_label, next) => {
    const agentId = await agent();
    await db().insert(t.evalDatasetVersions).values({ workspaceId, agentId, fingerprint: 'f1', number: 1 });
    // A fingerprint keeps the number it had, and a number names one fingerprint per agent (AC-45).
    await expect(db().insert(t.evalDatasetVersions).values({ workspaceId, agentId, ...next })).rejects.toMatchObject({
      cause: { code: '23505' },
    });
  });

  it('numbers dataset versions per agent', async () => {
    const first = await agent();
    const second = await agent();
    await db().insert(t.evalDatasetVersions).values({ workspaceId, agentId: first, fingerprint: 'f1', number: 1 });
    const [other] = await db()
      .insert(t.evalDatasetVersions)
      .values({ workspaceId, agentId: second, fingerprint: 'f1', number: 1 })
      .returning();
    // Each agent starts its own numbering at 1, even for the same case content (AC-45).
    expect(other).toMatchObject({ agentId: second, fingerprint: 'f1', number: 1 });
  });

  it('rejects a second result for the same case and trial of a run (unique violation 23505)', async () => {
    const agentId = await agent();
    const [run] = await db().insert(t.evalRuns).values(runValues(agentId, { trials: 2 })).returning();
    const result = (trial: number) => ({
      runId: run!.id,
      caseId: '00000000-0000-4000-8000-000000000002',
      caseName: 'Case',
      trial,
      status: 'scored' as const,
      expectations: [],
      keptFindings: [],
      droppedFindings: [],
      pass: true,
      durationMs: 10,
    });
    await db().insert(t.evalRunResults).values([result(1), result(2)]);
    // Each case-trial of a run is stored once.
    await expect(db().insert(t.evalRunResults).values(result(2))).rejects.toMatchObject({
      cause: { code: '23505' },
    });
  });

  /** One case with a finished run and its result, plus a dataset version, for one agent. */
  const agentWithHistory = async () => {
    const agentId = await agent();
    const [stored] = await db().insert(t.evalCases).values(caseValues(agentId)).returning();
    const [run] = await db()
      .insert(t.evalRuns)
      .values(runValues(agentId, { status: 'succeeded', cases: [{ id: stored!.id, name: stored!.name }] }))
      .returning();
    await db().insert(t.evalRunResults).values({
      runId: run!.id,
      caseId: stored!.id,
      caseName: stored!.name,
      trial: 1,
      status: 'scored',
      expectations: [],
      keptFindings: [],
      droppedFindings: [],
      pass: false,
      durationMs: 10,
    });
    await db().insert(t.evalDatasetVersions).values({ workspaceId, agentId, fingerprint: 'a1b2c3d4', number: 1 });
    return { agentId, caseId: stored!.id, runId: run!.id };
  };

  it('deletes the cases, runs, results and dataset versions of a deleted agent', async () => {
    const { agentId, runId } = await agentWithHistory();

    await db().delete(t.agents).where(eq(t.agents.id, agentId));

    // An agent deleted: its cases and runs are deleted with it (spec Edge cases).
    expect({
      cases: await db().select().from(t.evalCases).where(eq(t.evalCases.agentId, agentId)),
      runs: await db().select().from(t.evalRuns).where(eq(t.evalRuns.agentId, agentId)),
      results: await db().select().from(t.evalRunResults).where(eq(t.evalRunResults.runId, runId)),
      versions: await db().select().from(t.evalDatasetVersions).where(eq(t.evalDatasetVersions.agentId, agentId)),
    }).toEqual({ cases: [], runs: [], results: [], versions: [] });
  });

  it('keeps the run results and the run copy of a deleted case', async () => {
    const { caseId, runId } = await agentWithHistory();

    await db().delete(t.evalCases).where(eq(t.evalCases.id, caseId));

    const results = await db().select().from(t.evalRunResults).where(eq(t.evalRunResults.runId, runId));
    const [run] = await db().select().from(t.evalRuns).where(eq(t.evalRuns.id, runId));
    // Runs that used a deleted case keep its results under the saved case id (AC-19).
    expect(results).toEqual([expect.objectContaining({ caseId, caseName: 'Hard-coded token' })]);
    // The run keeps its frozen copy of the case.
    expect(run!.cases).toEqual([{ id: caseId, name: 'Hard-coded token' }]);
  });

  /** A pull request with one review finding in the test workspace. */
  const findingOnPr = async (number: number) => {
    const [repo] = await db()
      .insert(t.repos)
      .values({ workspaceId, owner: 'acme', name: `api-${number}`, fullName: `acme/api-${number}`, clonePath: `/c/${number}` })
      .returning();
    const [pr] = await db()
      .insert(t.pullRequests)
      .values({ workspaceId, repoId: repo!.id, number, title: 'PR', author: 'a', branch: 'f', base: 'main', headSha: 'h' })
      .returning();
    const [review] = await db().insert(t.reviews).values({ workspaceId, prId: pr!.id, kind: 'review' }).returning();
    const [finding] = await db()
      .insert(t.findings)
      .values({
        reviewId: review!.id,
        file: 'src/a.ts',
        startLine: 1,
        endLine: 1,
        severity: 'CRITICAL',
        category: 'security',
        title: 'Token',
        rationale: 'Hard-coded.',
        confidence: 0.9,
      })
      .returning();
    return { prId: pr!.id, reviewId: review!.id, findingId: finding!.id };
  };

  it('keeps a case and clears its source finding when the finding is deleted', async () => {
    const agentId = await agent();
    const { prId, reviewId, findingId } = await findingOnPr(101);
    const [stored] = await db()
      .insert(t.evalCases)
      .values(caseValues(agentId, { sourceFindingId: findingId, sourcePrId: prId }))
      .returning();

    await db().delete(t.reviews).where(eq(t.reviews.id, reviewId));

    const [after] = await db().select().from(t.evalCases).where(eq(t.evalCases.id, stored!.id));
    // A case saved from a finding outlives the finding; only the reference is cleared (AC-5).
    expect(after).toMatchObject({ sourceFindingId: null, sourcePrId: prId });
  });

  it('keeps a case and clears its source references when the pull request is deleted', async () => {
    const agentId = await agent();
    const { prId, findingId } = await findingOnPr(102);
    const [stored] = await db()
      .insert(t.evalCases)
      .values(caseValues(agentId, { sourceFindingId: findingId, sourcePrId: prId }))
      .returning();

    await db().delete(t.pullRequests).where(eq(t.pullRequests.id, prId));

    const [after] = await db().select().from(t.evalCases).where(eq(t.evalCases.id, stored!.id));
    // The case keeps its stored diff and expectations without the pull request (AC-5).
    expect(after).toMatchObject({ sourceFindingId: null, sourcePrId: null, name: 'Hard-coded token' });
  });
});
