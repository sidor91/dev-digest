import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  EvalCaseResult,
  EvalRun,
  EvalRunAllResponse,
  EvalRunDetail,
  EvalRunEstimate,
  type EvalCaseInput,
} from '@devdigest/shared';
import type { LLMProvider, StructuredRequest, StructuredResult } from '@devdigest/shared/adapters';
import { buildApp } from '../src/app.js';
import { MockGitClient, MockGitHubClient, MockSecretsProvider } from '../src/adapters/mocks.js';
import * as t from '../src/db/schema.js';
import { seed } from '../src/db/seed.js';
import { loadConfig, type AppConfig } from '../src/platform/config.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';

/**
 * T9 eval runs (SPEC-2026-12-13-eval-pipeline, AC-19, AC-23..AC-35, AC-43..AC-45)
 * through `buildApp` over real Postgres, with a stub OpenRouter provider. No
 * model, GitHub or Git call is made.
 */

const suite = (await dockerAvailable()) ? describe : describe.skip;

const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const SECRET = 'sk-live-REALLOOKING-0123456789';

/** `src/a.ts`, new-side lines 10 to 12. */
const DIFF = [
  'diff --git a/src/a.ts b/src/a.ts',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -10,2 +10,3 @@',
  ' const a = 1;',
  `+const token = "${SECRET}";`,
  ' const b = 2;',
].join('\n');

const finding = (line: number) => ({
  id: `f-${line}`,
  severity: 'CRITICAL',
  category: 'security',
  title: 'Hard-coded secret',
  file: 'src/a.ts',
  start_line: line,
  end_line: line,
  rationale: 'A key is committed.',
  confidence: 0.9,
});

/** A stub provider; while `holding`, each call (or each call `holdIf` picks) waits until `release()`. */
class GateLlm implements LLMProvider {
  readonly id = 'openrouter' as const;
  readonly requests: StructuredRequest<unknown>[] = [];
  holding = false;
  holdIf: ((req: StructuredRequest<unknown>) => boolean) | null = null;
  findings: unknown[] = [finding(11)];
  costUsd: number | null = 0.0004;
  private waiting: (() => void)[] = [];

  async listModels() {
    return [];
  }
  async complete(): Promise<never> {
    throw new Error('not used');
  }
  async embed(): Promise<never> {
    throw new Error('not used');
  }
  async completeStructured<T>(req: StructuredRequest<T>): Promise<StructuredResult<T>> {
    this.requests.push(req as StructuredRequest<unknown>);
    const held = this.holding && (this.holdIf?.(req as StructuredRequest<unknown>) ?? true);
    if (held) await new Promise<void>((resolve) => this.waiting.push(resolve));
    const data = req.schema.parse({ verdict: 'comment', summary: 's', score: 50, findings: this.findings });
    return { data, model: req.model, tokensIn: 10, tokensOut: 5, costUsd: this.costUsd, raw: '{}', attempts: 1 };
  }
  release() {
    this.holding = false;
    this.holdIf = null;
    for (const resolve of this.waiting.splice(0)) resolve();
  }
}

function caseInput(overrides: Partial<EvalCaseInput> = {}): EvalCaseInput {
  return {
    name: 'Hard-coded token',
    input_diff: DIFF,
    pr_title: 'Add the payments client',
    pr_description: 'Adds a client for the payments API.',
    expectations: [{ kind: 'must_find', file: 'src/a.ts', start_line: 11, end_line: 11 }],
    expect_no_findings: false,
    notes: null,
    ...overrides,
  };
}

suite('eval run routes', () => {
  let pg: PgFixture;
  let app: FastifyInstance;
  let llm: GateLlm;
  let workspaceId: string;
  let foreignWorkspaceId: string;
  let agentCount = 0;

  const db = () => pg.handle.db;

  const build = (env: Record<string, string> = {}, provider: LLMProvider = llm, patch: Partial<AppConfig> = {}) =>
    buildApp({
      config: { ...loadConfig({ ...process.env, NODE_ENV: 'test', ...env } as NodeJS.ProcessEnv), ...patch },
      db: db(),
      overrides: {
        git: new MockGitClient(),
        github: new MockGitHubClient(),
        secrets: new MockSecretsProvider(),
        llm: { openrouter: provider },
      },
    });

  const insertAgent = async (values: Partial<typeof t.agents.$inferInsert> = {}) => {
    agentCount += 1;
    const [row] = await db()
      .insert(t.agents)
      .values({
        workspaceId,
        name: `Run Reviewer ${agentCount}`,
        provider: 'openrouter',
        model: 'deepseek/deepseek-v4-flash',
        systemPrompt: 'Find security issues.',
        version: 4,
        ...values,
      })
      .returning();
    return row!.id;
  };

  const addCase = async (agentId: string, input: EvalCaseInput = caseInput()) => {
    const res = await app.inject({ method: 'POST', url: `/agents/${agentId}/eval-cases`, payload: input });
    expect(res.statusCode, res.body).toBe(201);
    return res.json().id as string;
  };

  const startRun = (agentId: string, payload?: object, target = app) =>
    target.inject({ method: 'POST', url: `/agents/${agentId}/eval-runs`, ...(payload ? { payload } : {}) });
  const readRun = (runId: string) => app.inject({ method: 'GET', url: `/eval-runs/${runId}` });

  const waitForEnd = async (runId: string): Promise<EvalRunDetail> => {
    let detail: EvalRunDetail | undefined;
    await vi.waitFor(
      async () => {
        detail = EvalRunDetail.parse((await readRun(runId)).json());
        // The run has ended.
        expect(['succeeded', 'failed']).toContain(detail.status);
      },
      { timeout: 10_000, interval: 25 },
    );
    return detail!;
  };

  beforeAll(async () => {
    pg = await startPg();
    ({ workspaceId } = await seed(db()));
    const [foreign] = await db().insert(t.workspaces).values({ name: 'eval-runs-foreign' }).returning();
    foreignWorkspaceId = foreign!.id;
    llm = new GateLlm();
    app = await build();
  });

  afterEach(() => {
    llm.release();
    llm.findings = [finding(11)];
    llm.costUsd = 0.0004;
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    llm?.release();
    await app?.close();
    await pg?.stop();
  });

  it('answers 202 with a queued run that copied every case, the configuration and the scoring rule version, then executes it (AC-23, AC-25, AC-44)', async () => {
    const agentId = await insertAgent();
    const [enabled, disabledLink, disabledSkill, empty, second] = await db()
      .insert(t.skills)
      .values(
        ['Secrets', 'Off link', 'Off skill', 'Empty', 'Env vars'].map((name, index) => ({
          workspaceId,
          name,
          description: name,
          type: 'security' as const,
          source: 'manual' as const,
          body: name === 'Empty' ? '   ' : `Rule ${name}.`,
          version: index + 1,
          enabled: name !== 'Off skill',
        })),
      )
      .returning();
    await db().insert(t.agentSkills).values([
      { agentId, skillId: second!.id, order: 2 },
      { agentId, skillId: enabled!.id, order: 0 },
      { agentId, skillId: disabledLink!.id, order: 1, enabled: false },
      { agentId, skillId: disabledSkill!.id, order: 3 },
      { agentId, skillId: empty!.id, order: 4 },
    ]);
    const first = await addCase(agentId);
    const other = await addCase(agentId, caseInput({ name: 'Clean change', expectations: [], expect_no_findings: true }));
    llm.holding = true;

    const res = await startRun(agentId, { trials: 2 });

    // The start answers 202 with the run queued, before any case-trial finished.
    expect(res.statusCode, res.body).toBe(202);
    const run = EvalRun.parse(res.json());
    expect(run).toMatchObject({
      agent_id: agentId,
      status: 'queued',
      trials: 2,
      case_count: 2,
      scoring_rule_version: 'file-line-overlap/1',
      dataset_version: { number: 1, fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/) },
      progress: { done: 0, total: 4 },
      finished_at: null,
    });
    // The run keeps the agent configuration with the enabled, non-empty linked skills in link order.
    expect(run.config).toEqual({
      agent_version: 4,
      provider: 'openrouter',
      model: 'deepseek/deepseek-v4-flash',
      system_prompt: 'Find security issues.',
      strategy: 'single-pass',
      skills: [
        { id: enabled!.id, name: 'Secrets', version: 1 },
        { id: second!.id, name: 'Env vars', version: 5 },
      ],
    });
    const [stored] = await db().select().from(t.evalRuns).where(eq(t.evalRuns.id, run.id));
    // The stored copy holds the skill texts and every case with its saved id.
    expect((stored!.config as { skills: { body: string }[] }).skills.map((skill) => skill.body)).toEqual([
      'Rule Secrets.',
      'Rule Env vars.',
    ]);
    expect((stored!.cases as { id: string; input_diff: string }[]).map(({ id, input_diff }) => ({ id, input_diff }))).toEqual([
      { id: first, input_diff: DIFF },
      { id: other, input_diff: DIFF },
    ]);

    llm.release();
    const detail = await waitForEnd(run.id);
    // Each case ran twice; the run succeeded with the metrics of its four case-trials.
    expect(detail.results.map(({ case_id, trial }) => `${case_id === first ? 'first' : 'other'}#${trial}`)).toEqual([
      'first#1',
      'first#2',
      'other#1',
      'other#2',
    ]);
    expect(detail).toMatchObject({
      status: 'succeeded',
      progress: { done: 4, total: 4 },
      metrics: { recall: 1, precision: 0.5, case_trials_passed: 2, case_trials_scored: 4, case_trials_errored: 0 },
      cost_partial: false,
      finished_at: expect.any(String),
      duration_ms: expect.any(Number),
    });
    // The cost is the sum of the four case-trial costs.
    expect(detail.cost_usd).toBeCloseTo(0.0016, 10);
  });

  it('gives the model the copied prompt and scores against the copied case after both change (AC-24)', async () => {
    const agentId = await insertAgent();
    const caseId = await addCase(agentId);
    llm.holding = true;
    const earlier = llm.requests.length;
    const run = EvalRun.parse((await startRun(agentId)).json());
    await vi.waitFor(() => expect(llm.requests.length).toBeGreaterThan(earlier));
    const before = llm.requests.length;

    await db().update(t.agents).set({ systemPrompt: 'Only style.' }).where(eq(t.agents.id, agentId));
    const edited = await app.inject({
      method: 'PUT',
      url: `/eval-cases/${caseId}`,
      payload: caseInput({ expectations: [{ kind: 'must_find', file: 'src/a.ts', start_line: 12, end_line: 12 }] }),
    });
    expect(edited.statusCode, edited.body).toBe(200);
    llm.release();
    const detail = await waitForEnd(run.id);

    // The model got the prompt copied at the start.
    expect(llm.requests[before - 1]!.messages[0]!.content).toContain('Find security issues.');
    // The finding on line 11 is scored against the copied expectation on line 11.
    expect(detail.results[0]).toMatchObject({ pass: true, expectations: [{ start_line: 11, outcome: 'found' }] });
  });

  it('runs one trial when the body has no trial count', async () => {
    const agentId = await insertAgent();
    await addCase(agentId);

    const res = await startRun(agentId);

    // Without a trial count the run has one trial.
    expect(res.statusCode, res.body).toBe(202);
    expect(EvalRun.parse(res.json()).trials).toBe(1);
    await waitForEnd(res.json().id);
  });

  it.each([0, 6, 2.5, '2', null])('rejects the trial count %j with 422 and starts nothing (AC-27)', async (trials) => {
    const agentId = await insertAgent();
    await addCase(agentId);

    const res = await startRun(agentId, { trials });

    // A trial count that is not an integer from 1 to 5 is refused.
    expect(res.statusCode, res.body).toBe(422);
    const runs = await db().select().from(t.evalRuns).where(eq(t.evalRuns.agentId, agentId));
    expect(runs).toEqual([]);
  });

  it.each([1, 5])('accepts the trial count %i (AC-27)', async (trials) => {
    const agentId = await insertAgent();
    await addCase(agentId);

    const res = await startRun(agentId, { trials });

    // The bounds of the trial count are accepted.
    expect(res.statusCode, res.body).toBe(202);
    await waitForEnd(res.json().id);
  });

  it('rejects a run of an agent without cases with 422 no_cases (AC-28)', async () => {
    const agentId = await insertAgent();

    const res = await startRun(agentId);

    // An agent with no eval cases cannot be run.
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().error.code).toBe('no_cases');
  });

  it('rejects a second run of an agent with an active run with 409 run_active and queues nothing (AC-29)', async () => {
    const agentId = await insertAgent();
    await addCase(agentId);
    llm.holding = true;
    const first = await startRun(agentId);
    expect(first.statusCode, first.body).toBe(202);

    const second = await startRun(agentId);

    // The second start is refused while the first is queued or running.
    expect(second.statusCode, second.body).toBe(409);
    expect(second.json().error.code).toBe('run_active');
    const runs = await db().select().from(t.evalRuns).where(eq(t.evalRuns.agentId, agentId));
    expect(runs).toHaveLength(1);
    llm.release();
    await waitForEnd(first.json().id);
  });

  it('runs the runs of two agents in parallel (AC-30)', async () => {
    const one = await insertAgent();
    const two = await insertAgent();
    await addCase(one);
    await addCase(two);
    llm.holding = true;
    const before = llm.requests.length;

    const runs = [await startRun(one), await startRun(two)];

    // Both agents' first case-trials reach the provider while neither has finished.
    await vi.waitFor(() => expect(llm.requests.length - before).toBe(2));
    llm.release();
    await Promise.all(runs.map((res) => waitForEnd(res.json().id)));
  });

  it('ends the run failed with the reason and no case results when the provider cannot be resolved (AC-31)', async () => {
    const agentId = await insertAgent({ provider: 'anthropic' });
    await addCase(agentId);

    const res = await startRun(agentId);
    const detail = await waitForEnd(res.json().id);

    // A missing key fails the run with the provider's reason and no case results.
    expect(detail).toMatchObject({
      status: 'failed',
      failure_reason: 'ANTHROPIC_API_KEY is not configured',
      results: [],
      metrics: { case_trials_scored: 0, case_trials_errored: 0 },
    });
  });

  it('records a failed case-trial as errored, and a run of only errored case-trials as failed (AC-32, AC-33)', async () => {
    const agentId = await insertAgent();
    await addCase(agentId);
    llm.findings = [{ not: 'a finding' }];

    const detail = await waitForEnd((await startRun(agentId)).json().id);

    // The invalid model output errors the case-trial, and with no scored case-trial the run fails.
    expect(detail).toMatchObject({
      status: 'failed',
      failure_reason: 'No case could be scored',
      metrics: { case_trials_errored: 1, case_trials_scored: 0 },
      results: [{ status: 'errored', error: expect.any(String), pass: null }],
      cost_usd: null,
      cost_partial: true,
    });
  });

  it('marks the cost partial when a case-trial cost is unknown (AC-43)', async () => {
    const agentId = await insertAgent();
    await addCase(agentId);
    llm.costUsd = null;

    const detail = await waitForEnd((await startRun(agentId)).json().id);

    // An unknown case-trial cost leaves the run cost unknown and partial.
    expect(detail).toMatchObject({ status: 'succeeded', cost_usd: null, cost_partial: true });
  });

  it('keeps the results of a deleted case and marks it deleted (AC-19)', async () => {
    const agentId = await insertAgent();
    const caseId = await addCase(agentId);
    const run = await waitForEnd((await startRun(agentId)).json().id);

    const deleted = await app.inject({ method: 'DELETE', url: `/eval-cases/${caseId}` });
    expect(deleted.statusCode).toBe(200);
    const detail = EvalRunDetail.parse((await readRun(run.id)).json());

    // The run still shows the case's result, now marked deleted.
    expect(detail.results).toEqual([{ ...run.results[0], case_deleted: true }]);
  });

  it('shows the progress of a running run as finished case-trials out of all (AC-35)', async () => {
    const agentId = await insertAgent();
    await addCase(agentId);
    await addCase(agentId, caseInput({ name: 'Second' }));
    llm.holding = true;
    const earlier = llm.requests.length;
    const runId = (await startRun(agentId)).json().id as string;
    await vi.waitFor(() => expect(llm.requests.length).toBeGreaterThan(earlier));

    const running = EvalRunDetail.parse((await readRun(runId)).json());

    // While its first case-trial runs, the run is running with none of two done.
    expect(running).toMatchObject({ status: 'running', progress: { done: 0, total: 2 } });
    llm.release();
    await waitForEnd(runId);
  });

  it('numbers dataset versions per agent: same content keeps its number, changed content gets the next (AC-45)', async () => {
    const agentId = await insertAgent();
    const caseId = await addCase(agentId);
    const first = await waitForEnd((await startRun(agentId)).json().id);
    await app.inject({ method: 'PUT', url: `/eval-cases/${caseId}`, payload: caseInput({ name: 'Renamed only' }) });
    const second = await waitForEnd((await startRun(agentId)).json().id);
    await app.inject({ method: 'PUT', url: `/eval-cases/${caseId}`, payload: caseInput({ pr_title: 'Changed title' }) });
    const third = await waitForEnd((await startRun(agentId)).json().id);
    const otherAgent = await insertAgent();
    await addCase(otherAgent);
    const fourth = await waitForEnd((await startRun(otherAgent)).json().id);

    // A rename keeps the dataset version; changed PR meta gets the next number; another agent starts at 1.
    expect([first, second, third, fourth].map((run) => run.dataset_version.number)).toEqual([1, 1, 2, 1]);
    expect(second.dataset_version.fingerprint).toBe(first.dataset_version.fingerprint);
    expect(fourth.dataset_version.fingerprint).toBe(first.dataset_version.fingerprint);
  });

  it('answers 404 for an agent or run of another workspace, or one that does not exist', async () => {
    const [foreignAgent] = await db()
      .insert(t.agents)
      .values({ workspaceId: foreignWorkspaceId, name: 'Foreign', provider: 'openrouter', model: 'm', systemPrompt: 'p' })
      .returning();
    await db().insert(t.evalCases).values({
      workspaceId: foreignWorkspaceId,
      agentId: foreignAgent!.id,
      name: 'Foreign case',
      inputDiff: DIFF,
      prTitle: 't',
      prDescription: '',
      expectations: [{ kind: 'must_find', file: 'src/a.ts', start_line: 11, end_line: 11 }],
    });
    const [foreignRun] = await db()
      .insert(t.evalRuns)
      .values({
        workspaceId: foreignWorkspaceId,
        agentId: foreignAgent!.id,
        status: 'succeeded',
        datasetNumber: 1,
        datasetFingerprint: 'f',
        caseCount: 1,
        scoringRuleVersion: 'file-line-overlap/1',
        config: { agent_version: 1, provider: 'openrouter', model: 'm', system_prompt: 'p', strategy: 'single-pass', skills: [] },
        cases: [],
      })
      .returning();

    // Another workspace's agent and run, and unknown ids, are not found.
    expect((await startRun(foreignAgent!.id)).statusCode).toBe(404);
    expect((await startRun(UNKNOWN_ID)).statusCode).toBe(404);
    expect((await readRun(foreignRun!.id)).statusCode).toBe(404);
    expect((await readRun(UNKNOWN_ID)).statusCode).toBe(404);
    const runs = await db().select().from(t.evalRuns).where(eq(t.evalRuns.agentId, foreignAgent!.id));
    expect(runs).toHaveLength(1);
  });

  it('stops quietly when the agent is deleted mid-run, with its run and results', async () => {
    const agentId = await insertAgent();
    await addCase(agentId);
    await addCase(agentId, caseInput({ name: 'Second' }));
    llm.holding = true;
    const earlier = llm.requests.length;
    const runId = (await startRun(agentId)).json().id as string;
    await vi.waitFor(() => expect(llm.requests.length).toBeGreaterThan(earlier));
    const before = llm.requests.length;
    const warn = vi.spyOn(app.log, 'warn');

    await db().delete(t.agents).where(eq(t.agents.id, agentId));
    llm.release();
    await new Promise((resolve) => setTimeout(resolve, 200));

    // The run is gone with its agent, no further case-trial ran, and nothing was logged as a fault.
    expect((await readRun(runId)).statusCode).toBe(404);
    expect(llm.requests.length).toBe(before);
    expect(warn).not.toHaveBeenCalled();
  });

  it('never logs the case diff', async () => {
    const agentId = await insertAgent();
    await addCase(agentId);
    llm.findings = [{ not: 'a finding', echo: DIFF }];
    const logged: unknown[] = [];
    for (const level of ['error', 'warn', 'info'] as const) {
      vi.spyOn(app.log, level).mockImplementation((...args: unknown[]) => {
        logged.push(args);
      });
    }

    await waitForEnd((await startRun(agentId)).json().id);

    // No log line holds the secret of the case diff.
    const text = JSON.stringify(logged, (key, value) => (key === 'req' ? undefined : value));
    expect(text).toContain('eval run finished');
    expect(text).not.toContain(SECRET);
  });

  it('marks queued and running runs "Interrupted" when the API starts again (AC-34)', async () => {
    const agentId = await insertAgent();
    const other = await insertAgent();
    const values = (agent: string, status: 'queued' | 'running' | 'succeeded') => ({
      workspaceId,
      agentId: agent,
      status,
      datasetNumber: 1,
      datasetFingerprint: 'f',
      caseCount: 1,
      scoringRuleVersion: 'file-line-overlap/1',
      config: { agent_version: 1, provider: 'openrouter', model: 'm', system_prompt: 'p', strategy: 'single-pass', skills: [] },
      cases: [],
    });
    const [queued] = await db().insert(t.evalRuns).values(values(agentId, 'queued')).returning();
    const [running] = await db().insert(t.evalRuns).values(values(other, 'running')).returning();
    const [done] = await db().insert(t.evalRuns).values(values(other, 'succeeded')).returning();

    // Tests build the app with NODE_ENV=test, so this one opts in to the boot sweep.
    const restarted = await build({}, llm, { evalInterruptedSweep: true });
    await restarted.close();

    const rows = await db().select().from(t.evalRuns).where(eq(t.evalRuns.workspaceId, workspaceId));
    const byId = new Map(rows.map((row) => [row.id, row]));
    // The queued and running runs are failed "Interrupted" with a finish time; the finished run is untouched.
    expect(byId.get(queued!.id)).toMatchObject({ status: 'failed', failureReason: 'Interrupted', finishedAt: expect.any(Date) });
    expect(byId.get(running!.id)).toMatchObject({ status: 'failed', failureReason: 'Interrupted' });
    expect(byId.get(done!.id)).toMatchObject({ status: 'succeeded', failureReason: null });
  });

  it('keeps the cost of the stored case-trials, marked partial, on a run marked "Interrupted" (AC-34, AC-43)', async () => {
    const agentId = await insertAgent();
    const other = await insertAgent();
    const another = await insertAgent();
    const run = (agent: string, status: 'queued' | 'running', progressTotal: number) => ({
      workspaceId,
      agentId: agent,
      status,
      datasetNumber: 1,
      datasetFingerprint: 'f',
      caseCount: 1,
      progressTotal,
      scoringRuleVersion: 'file-line-overlap/1',
      config: { agent_version: 1, provider: 'openrouter', model: 'm', system_prompt: 'p', strategy: 'single-pass', skills: [] },
      cases: [],
    });
    const result = (runId: string, trial: number, costUsd: number | null) => ({
      runId,
      caseId: UNKNOWN_ID,
      caseName: 'Hard-coded token',
      trial,
      status: 'scored' as const,
      expectations: [],
      keptFindings: [],
      droppedFindings: [],
      pass: true,
      costUsd,
      durationMs: 10,
    });
    // Two of two case-trials stored, one without a cost; one of two stored, with a cost; none stored.
    const [unknownCost] = await db().insert(t.evalRuns).values(run(agentId, 'running', 2)).returning();
    const [unfinished] = await db().insert(t.evalRuns).values(run(other, 'running', 2)).returning();
    const [untouched] = await db().insert(t.evalRuns).values(run(another, 'queued', 2)).returning();
    await db().insert(t.evalRunResults).values([
      result(unknownCost!.id, 1, 0.01),
      result(unknownCost!.id, 2, null),
      result(unfinished!.id, 1, 0.02),
    ]);

    const restarted = await build({}, llm, { evalInterruptedSweep: true });
    await restarted.close();

    const rows = await db().select().from(t.evalRuns).where(eq(t.evalRuns.workspaceId, workspaceId));
    const byId = new Map(rows.map((row) => [row.id, row]));
    // A stored cost of 0.01 and an unknown one: the run reports 0.01, marked partial.
    expect(byId.get(unknownCost!.id)).toMatchObject({ status: 'failed', failureReason: 'Interrupted', costUsd: 0.01, costPartial: true });
    // One of two case-trials stored with a cost of 0.02: the run reports 0.02, marked partial because the other never ran.
    expect(byId.get(unfinished!.id)).toMatchObject({ status: 'failed', costUsd: 0.02, costPartial: true });
    // A run with no stored case-trial has no cost to report.
    expect(byId.get(untouched!.id)).toMatchObject({ status: 'failed', costUsd: null, costPartial: false });
  });

  it('leaves a queued run queued when an app is built under NODE_ENV=test without opting in to the boot sweep', async () => {
    const agentId = await insertAgent();
    const [queued] = await db()
      .insert(t.evalRuns)
      .values({
        workspaceId,
        agentId,
        status: 'queued',
        datasetNumber: 1,
        datasetFingerprint: 'f',
        caseCount: 1,
        scoringRuleVersion: 'file-line-overlap/1',
        config: { agent_version: 1, provider: 'openrouter', model: 'm', system_prompt: 'p', strategy: 'single-pass', skills: [] },
        cases: [],
      })
      .returning();

    // A test app, such as the no-database route smoke tests, built against a database that holds another API's run.
    const testApp = await build();
    await testApp.close();

    const [row] = await db().select().from(t.evalRuns).where(eq(t.evalRuns.id, queued!.id));
    // The run of the other API is not marked "Interrupted": it stays queued with no finish time.
    expect(row).toMatchObject({ status: 'queued', failureReason: null, finishedAt: null });
    await db().delete(t.evalRuns).where(eq(t.evalRuns.id, queued!.id));
  });

  it('rejects the eleventh run start within a minute with 429 (rate limit)', async () => {
    const limited = await build({ NODE_ENV: 'production', LOG_LEVEL: 'silent' });
    try {
      const codes: number[] = [];
      for (let i = 0; i < 11; i++) codes.push((await startRun(UNKNOWN_ID, undefined, limited)).statusCode);

      // Ten starts are answered; the eleventh is limited.
      expect(codes).toEqual([...Array(10).fill(404), 429]);
    } finally {
      await limited.close();
    }
  });
  // ---- T10: estimates, "Run all agents", trial runs ----

  const estimate = (agentId: string, query = '') =>
    app.inject({ method: 'GET', url: `/agents/${agentId}/eval-runs/estimate${query}` });
  const estimateAll = (query = '') => app.inject({ method: 'GET', url: `/eval-runs/all/estimate${query}` });
  const runAll = (payload?: object, target = app) =>
    target.inject({ method: 'POST', url: '/eval-runs/all', ...(payload ? { payload } : {}) });
  const trialContent = (agentId: string, payload: object, target = app) =>
    target.inject({ method: 'POST', url: `/agents/${agentId}/eval-cases/trial`, payload });
  const trialSaved = (caseId: string, target = app) =>
    target.inject({ method: 'POST', url: `/eval-cases/${caseId}/trial` });
  const resultCount = async () => (await db().select({ id: t.evalRunResults.id }).from(t.evalRunResults)).length;
  /** Disables every agent of the workspace, so "Run all agents" starts only the agents a test adds next. */
  const disableOtherAgents = async () => {
    await db().update(t.agents).set({ enabled: false }).where(eq(t.agents.workspaceId, workspaceId));
  };
  const userMessages = (req: StructuredRequest<unknown>) => JSON.stringify(req.messages);

  it('estimates reviews without a cost until the agent has a finished run with a known cost, then prices them from its latest such run (AC-22)', async () => {
    const agentId = await insertAgent();
    await addCase(agentId);
    await addCase(agentId, caseInput({ name: 'Second' }));

    const before = await estimate(agentId, '?trials=3');
    // 2 cases × 3 trials make 6 reviews; no finished run gives no cost.
    expect(before.statusCode, before.body).toBe(200);
    expect(EvalRunEstimate.parse(before.json())).toEqual({
      trials: 3,
      reviews: 6,
      estimated_cost_usd: null,
      estimate_partial: false,
    });

    llm.costUsd = 0.0004;
    await waitForEnd((await startRun(agentId)).json().id);
    // Each review is priced at the mean case-trial cost of the finished run.
    expect((await estimate(agentId, '?trials=3')).json().estimated_cost_usd).toBeCloseTo(0.0024, 10);

    llm.costUsd = 0.001;
    await waitForEnd((await startRun(agentId)).json().id);
    // The latest finished run with a known cost is the basis.
    expect((await estimate(agentId, '?trials=3')).json().estimated_cost_usd).toBeCloseTo(0.006, 10);

    llm.costUsd = null;
    const unknownCost = await waitForEnd((await startRun(agentId)).json().id);
    llm.costUsd = 0.5;
    llm.findings = [{ not: 'a finding' }];
    const failed = await waitForEnd((await startRun(agentId)).json().id);
    expect([unknownCost.status, unknownCost.cost_usd, failed.status]).toEqual(['succeeded', null, 'failed']);
    // A later run with an unknown cost, or a failed run, is not a basis.
    expect((await estimate(agentId, '?trials=3')).json().estimated_cost_usd).toBeCloseTo(0.006, 10);
  });

  it('estimates one trial by default and rejects a trial count outside 1 to 5 with 422, and a foreign or unknown agent with 404', async () => {
    const agentId = await insertAgent();
    await addCase(agentId);
    const [foreignAgent] = await db()
      .insert(t.agents)
      .values({ workspaceId: foreignWorkspaceId, name: 'Foreign estimate', provider: 'openrouter', model: 'm', systemPrompt: 'p' })
      .returning();

    // Without a trial count the estimate is for one trial.
    expect((await estimate(agentId)).json()).toMatchObject({ trials: 1, reviews: 1 });
    // Trial counts that are not an integer from 1 to 5 are rejected.
    for (const query of ['?trials=0', '?trials=6', '?trials=1.5', '?trials=abc']) {
      expect((await estimate(agentId, query)).statusCode, query).toBe(422);
      expect((await estimateAll(query)).statusCode, query).toBe(422);
    }
    // Another workspace's agent and an unknown agent are not found.
    expect((await estimate(foreignAgent!.id)).statusCode).toBe(404);
    expect((await estimate(UNKNOWN_ID)).statusCode).toBe(404);
  });

  it('estimates "Run all agents" over the agents it would start and marks the total partial when one has no estimate (AC-22)', async () => {
    await disableOtherAgents();
    const priced = await insertAgent();
    await addCase(priced);
    await addCase(priced, caseInput({ name: 'Second' }));
    llm.costUsd = 0.0004;
    await waitForEnd((await startRun(priced)).json().id);
    const unpriced = await insertAgent();
    await addCase(unpriced);
    const disabled = await insertAgent({ enabled: false });
    await addCase(disabled);
    await insertAgent();
    const busy = await insertAgent();
    await addCase(busy);
    llm.holding = true;
    const busyRun = (await startRun(busy)).json().id as string;

    const res = await estimateAll('?trials=2');

    // Reviews of the priced and unpriced agents ((2 + 1) × 2); the cost covers only the priced one, so it is partial.
    expect(res.statusCode, res.body).toBe(200);
    expect(EvalRunEstimate.parse(res.json())).toEqual({
      trials: 2,
      reviews: 6,
      estimated_cost_usd: expect.closeTo(0.0016, 10),
      estimate_partial: true,
    });
    llm.release();
    await waitForEnd(busyRun);
  });

  it('queues one run per enabled agent with cases and no active run, and reports each skipped agent with its reason (AC-60, AC-30)', async () => {
    await disableOtherAgents();
    const one = await insertAgent();
    await addCase(one);
    const two = await insertAgent();
    await addCase(two);
    await addCase(two, caseInput({ name: 'Second' }));
    const disabled = await insertAgent({ enabled: false });
    await addCase(disabled);
    const empty = await insertAgent();
    const busy = await insertAgent();
    await addCase(busy);
    llm.holding = true;
    const earlier = llm.requests.length;
    const busyRun = (await startRun(busy)).json().id as string;
    await vi.waitFor(() => expect(llm.requests.length).toBe(earlier + 1));
    const before = llm.requests.length;

    const res = await runAll({ trials: 2 });

    // The start answers 202 with the queued runs of the two runnable agents, two trials each.
    expect(res.statusCode, res.body).toBe(202);
    const body = EvalRunAllResponse.parse(res.json());
    expect(body.started.map(({ agent_id, status, trials }) => ({ agent_id, status, trials })).sort((a, b) => a.agent_id.localeCompare(b.agent_id))).toEqual(
      [
        { agent_id: one, status: 'queued', trials: 2 },
        { agent_id: two, status: 'queued', trials: 2 },
      ].sort((a, b) => a.agent_id.localeCompare(b.agent_id)),
    );
    // The test's other agents are skipped with their reasons and names.
    const names = new Map(
      (await db().select({ id: t.agents.id, name: t.agents.name }).from(t.agents)).map((row) => [row.id, row.name]),
    );
    const ours = new Set([disabled, empty, busy]);
    expect(body.skipped.filter((item) => ours.has(item.agent_id))).toEqual(
      expect.arrayContaining([
        { agent_id: disabled, agent_name: names.get(disabled), reason: 'disabled' },
        { agent_id: empty, agent_name: names.get(empty), reason: 'no_cases' },
        { agent_id: busy, agent_name: names.get(busy), reason: 'run_active' },
      ]),
    );
    expect(body.skipped.filter((item) => ours.has(item.agent_id))).toHaveLength(3);
    // Agents disabled before the test are reported disabled and not started.
    expect(body.skipped.filter((item) => !ours.has(item.agent_id)).every((item) => item.reason === 'disabled')).toBe(true);
    // Both runs reach the model while neither has finished: they execute in parallel.
    await vi.waitFor(() => expect(llm.requests.length - before).toBe(2));

    llm.release();
    const ended = await Promise.all(body.started.map((run) => waitForEnd(run.id)));
    // Each run executed its own cases twice.
    expect(ended.map((run) => [run.agent_id, run.status, run.results.length]).sort()).toEqual(
      [
        [one, 'succeeded', 2],
        [two, 'succeeded', 4],
      ].sort(),
    );
    await waitForEnd(busyRun);
  });

  it('runs all agents with one trial when the body has none, and rejects a trial count outside 1 to 5 with 422', async () => {
    await disableOtherAgents();
    const agentId = await insertAgent();
    await addCase(agentId);
    const before = await db().select({ id: t.evalRuns.id }).from(t.evalRuns);

    const bad = await runAll({ trials: 6 });
    // A bad trial count starts nothing.
    expect(bad.statusCode).toBe(422);
    expect(await db().select({ id: t.evalRuns.id }).from(t.evalRuns)).toHaveLength(before.length);

    const res = await runAll();
    // No trial count means one trial.
    expect(res.statusCode, res.body).toBe(202);
    const body = EvalRunAllResponse.parse(res.json());
    expect(body.started.map(({ agent_id, trials }) => ({ agent_id, trials }))).toEqual([{ agent_id: agentId, trials: 1 }]);
    await waitForEnd(body.started[0]!.id);
  });

  it('runs the editor content once with the agent configuration and answers the trial result without storing anything (AC-20)', async () => {
    const agentId = await insertAgent();
    llm.findings = [finding(11), { ...finding(40), id: 'f-outside' }];
    llm.costUsd = 0.0007;
    const runsBefore = await db().select({ id: t.evalRuns.id }).from(t.evalRuns);
    const resultsBefore = await resultCount();

    const res = await trialContent(agentId, caseInput({ name: 'Unsaved trial' }));

    // The trial answers the expectation outcomes, kept and dropped findings with reasons, duration and cost.
    expect(res.statusCode, res.body).toBe(200);
    const result = EvalCaseResult.parse(res.json());
    expect(result).toMatchObject({
      case_id: null,
      case_name: 'Unsaved trial',
      case_deleted: false,
      trial: 1,
      status: 'scored',
      error: null,
      expectations: [{ kind: 'must_find', file: 'src/a.ts', start_line: 11, end_line: 11, outcome: 'found' }],
      kept_findings: [{ id: 'f-11', start_line: 11 }],
      dropped_findings: [{ finding: { id: 'f-outside', start_line: 40 }, reason: expect.any(String) }],
      pass: true,
      cost_usd: 0.0007,
      duration_ms: expect.any(Number),
    });
    // Nothing is stored: no run, no result and no case.
    expect(await db().select({ id: t.evalRuns.id }).from(t.evalRuns)).toHaveLength(runsBefore.length);
    expect(await resultCount()).toBe(resultsBefore);
    expect(await db().select().from(t.evalCases).where(eq(t.evalCases.agentId, agentId))).toEqual([]);
  });

  it('gives a trial run the same model inputs as a run case-trial, from the agent current configuration (AC-20, AC-21, AC-26)', async () => {
    const agentId = await insertAgent();
    const caseId = await addCase(agentId);
    await waitForEnd((await startRun(agentId)).json().id);
    const runRequest = llm.requests.at(-1)!;

    const saved = await trialSaved(caseId);
    // The saved case's trial answers with its id.
    expect(saved.statusCode, saved.body).toBe(200);
    expect(EvalCaseResult.parse(saved.json())).toMatchObject({ case_id: caseId, case_name: 'Hard-coded token', pass: true });
    // The model got exactly what the run's case-trial got.
    expect(llm.requests.at(-1)!.messages).toEqual(runRequest.messages);

    await db().update(t.agents).set({ systemPrompt: 'Look only for SQL injection.' }).where(eq(t.agents.id, agentId));
    await trialSaved(caseId);
    // A later trial uses the agent's current system prompt.
    expect(llm.requests.at(-1)!.messages[0]!.content).toContain('Look only for SQL injection.');
  });

  it('rejects trial content like a save, and a foreign or unknown agent or case with 404, without a model call (AC-20)', async () => {
    const agentId = await insertAgent();
    const [foreignAgent] = await db()
      .insert(t.agents)
      .values({ workspaceId: foreignWorkspaceId, name: 'Foreign trial', provider: 'openrouter', model: 'm', systemPrompt: 'p' })
      .returning();
    const [foreignCase] = await db()
      .insert(t.evalCases)
      .values({
        workspaceId: foreignWorkspaceId,
        agentId: foreignAgent!.id,
        name: 'Foreign trial case',
        inputDiff: DIFF,
        prTitle: 't',
        prDescription: '',
        expectations: [{ kind: 'must_find', file: 'src/a.ts', start_line: 11, end_line: 11 }],
      })
      .returning();
    const calls = llm.requests.length;
    const outside = caseInput({ expectations: [{ kind: 'must_find', file: 'src/a.ts', start_line: 50, end_line: 50 }] });

    const ruled = await trialContent(agentId, outside);
    const saved = await app.inject({ method: 'POST', url: `/agents/${agentId}/eval-cases`, payload: outside });
    // The case rules reject the content with the same 422 body a save answers.
    expect(ruled.statusCode).toBe(422);
    expect(ruled.json()).toEqual(saved.json());
    // A body that fails the contract is rejected.
    expect((await trialContent(agentId, { ...caseInput(), name: '' })).statusCode).toBe(422);
    // Another workspace's or an unknown agent or case is not found.
    expect((await trialContent(foreignAgent!.id, caseInput())).statusCode).toBe(404);
    expect((await trialContent(UNKNOWN_ID, caseInput())).statusCode).toBe(404);
    expect((await trialSaved(foreignCase!.id)).statusCode).toBe(404);
    expect((await trialSaved(UNKNOWN_ID)).statusCode).toBe(404);
    // No model call was made.
    expect(llm.requests.length).toBe(calls);
  });

  it('answers a trial run while a run of the same agent is still executing (AC-30)', async () => {
    const agentId = await insertAgent();
    await addCase(agentId);
    llm.holding = true;
    // Only the run's calls are held; the trial's PR title differs.
    llm.holdIf = (req) => userMessages(req).includes('Add the payments client');
    const run = EvalRun.parse((await startRun(agentId)).json());
    await vi.waitFor(async () => expect((await readRun(run.id)).json().status).toBe('running'));

    const res = await trialContent(agentId, caseInput({ name: 'Beside the run', pr_title: 'Trial beside a run' }));

    // The trial answered while the run is still running.
    expect(res.statusCode, res.body).toBe(200);
    expect(EvalCaseResult.parse(res.json()).status).toBe('scored');
    expect((await readRun(run.id)).json().status).toBe('running');
    llm.release();
    await waitForEnd(run.id);
  });

  it('limits "Run all agents" to 10 and each trial route to 20 requests a minute with 429 (rate limits)', async () => {
    const limited = await build({ NODE_ENV: 'production', LOG_LEVEL: 'silent' });
    try {
      const all: number[] = [];
      // A bad trial count starts nothing, so the limit is tested without runs.
      for (let i = 0; i < 11; i++) all.push((await runAll({ trials: 9 }, limited)).statusCode);
      const content: number[] = [];
      const saved: number[] = [];
      for (let i = 0; i < 21; i++) {
        content.push((await trialContent(UNKNOWN_ID, caseInput(), limited)).statusCode);
        saved.push((await trialSaved(UNKNOWN_ID, limited)).statusCode);
      }

      // Ten "Run all agents" requests are answered; the eleventh is limited.
      expect(all).toEqual([...Array(10).fill(422), 429]);
      // Twenty trial requests per route are answered; the twenty-first is limited.
      expect(content).toEqual([...Array(20).fill(404), 429]);
      expect(saved).toEqual([...Array(20).fill(404), 429]);
    } finally {
      await limited.close();
    }
  });
});
