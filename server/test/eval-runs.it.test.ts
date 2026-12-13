import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { EvalRun, EvalRunDetail, type EvalCaseInput } from '@devdigest/shared';
import type { LLMProvider, StructuredRequest, StructuredResult } from '@devdigest/shared/adapters';
import { buildApp } from '../src/app.js';
import { MockGitClient, MockGitHubClient, MockSecretsProvider } from '../src/adapters/mocks.js';
import * as t from '../src/db/schema.js';
import { seed } from '../src/db/seed.js';
import { loadConfig } from '../src/platform/config.js';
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

/** A stub provider; while `holding`, each call waits until `release()`. */
class GateLlm implements LLMProvider {
  readonly id = 'openrouter' as const;
  readonly requests: StructuredRequest<unknown>[] = [];
  holding = false;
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
    if (this.holding) await new Promise<void>((resolve) => this.waiting.push(resolve));
    const data = req.schema.parse({ verdict: 'comment', summary: 's', score: 50, findings: this.findings });
    return { data, model: req.model, tokensIn: 10, tokensOut: 5, costUsd: this.costUsd, raw: '{}', attempts: 1 };
  }
  release() {
    this.holding = false;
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

  const build = (env: Record<string, string> = {}, provider: LLMProvider = llm) =>
    buildApp({
      config: loadConfig({ ...process.env, NODE_ENV: 'test', ...env } as NodeJS.ProcessEnv),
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

    const restarted = await build();
    await restarted.close();

    const rows = await db().select().from(t.evalRuns).where(eq(t.evalRuns.workspaceId, workspaceId));
    const byId = new Map(rows.map((row) => [row.id, row]));
    // The queued and running runs are failed "Interrupted" with a finish time; the finished run is untouched.
    expect(byId.get(queued!.id)).toMatchObject({ status: 'failed', failureReason: 'Interrupted', finishedAt: expect.any(Date) });
    expect(byId.get(running!.id)).toMatchObject({ status: 'failed', failureReason: 'Interrupted' });
    expect(byId.get(done!.id)).toMatchObject({ status: 'succeeded', failureReason: null });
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
});
