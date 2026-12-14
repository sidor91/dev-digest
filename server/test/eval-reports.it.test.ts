import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EvalAgentDashboard, EvalCaseListItem, EvalComparison, EvalDashboardOverview, EvalRun, EvalRunDetail } from '@devdigest/shared';
import { buildApp } from '../src/app.js';
import { MockGitClient, MockGitHubClient, MockLLMProvider, MockSecretsProvider } from '../src/adapters/mocks.js';
import * as t from '../src/db/schema.js';
import { seed } from '../src/db/seed.js';
import { loadConfig } from '../src/platform/config.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';

/**
 * T11 read side of the eval pipeline (SPEC-2026-12-13-eval-pipeline, AC-46,
 * AC-47, AC-49..AC-52, AC-54, AC-56, AC-57, AC-59, AC-61..AC-67) through
 * `buildApp` over real Postgres. Runs and results are written straight into
 * the tables with chosen start times and metrics; no model call is made.
 */

const suite = (await dockerAvailable()) ? describe : describe.skip;

const DAY_MS = 86_400_000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS);
const RULE = 'file-line-overlap/1';

interface SkillCopy {
  id: string;
  name: string;
  version: number;
}

interface RunSpec {
  daysAgo: number;
  status?: 'queued' | 'running' | 'succeeded' | 'failed';
  failureReason?: string | null;
  agentVersion?: number;
  model?: string;
  systemPrompt?: string;
  skills?: SkillCopy[];
  fingerprint?: string;
  datasetNumber?: number;
  scoringRuleVersion?: string;
  trials?: number;
  metrics?: { recall: number | null; precision: number | null; grounding: number | null; invalid?: number };
  costUsd?: number | null;
  costPartial?: boolean;
  cases?: { id: string; name: string }[];
  /** `[caseId, pass]`; a null pass is an errored case-trial. */
  results?: [string, boolean | null][];
}

suite('eval report routes', () => {
  let pg: PgFixture;
  let app: FastifyInstance;
  let workspaceId: string;
  let foreignWorkspaceId: string;
  let agentCount = 0;

  const db = () => pg.handle.db;

  const insertAgent = async (values: Partial<typeof t.agents.$inferInsert> = {}) => {
    agentCount += 1;
    const [row] = await db()
      .insert(t.agents)
      .values({
        workspaceId,
        name: `Report Reviewer ${agentCount}`,
        provider: 'openrouter',
        model: 'deepseek/deepseek-v4-flash',
        systemPrompt: 'Find security issues.',
        version: 7,
        ...values,
      })
      .returning();
    return row!.id;
  };

  const insertCase = async (agentId: string, name: string) => {
    const [row] = await db()
      .insert(t.evalCases)
      .values({ workspaceId, agentId, name, inputDiff: 'diff', prTitle: 'PR', prDescription: '', expectations: [] })
      .returning();
    return row!.id;
  };

  const insertSkill = async (name: string, version: number) => {
    const [row] = await db()
      .insert(t.skills)
      .values({ workspaceId, name, description: name, type: 'security', source: 'manual', body: `Rule ${name}.`, version })
      .returning();
    return row!.id;
  };

  const insertRun = async (agentId: string, spec: RunSpec, ws = workspaceId) => {
    const metrics = spec.metrics ?? { recall: 0.8, precision: 0.9, grounding: 1 };
    const cases = spec.cases ?? [];
    const [row] = await db()
      .insert(t.evalRuns)
      .values({
        workspaceId: ws,
        agentId,
        status: spec.status ?? 'succeeded',
        failureReason: spec.failureReason ?? null,
        trials: spec.trials ?? 1,
        datasetNumber: spec.datasetNumber ?? 1,
        datasetFingerprint: spec.fingerprint ?? 'fp-a0a0a0a0',
        caseCount: cases.length,
        scoringRuleVersion: spec.scoringRuleVersion ?? RULE,
        config: {
          agent_version: spec.agentVersion ?? 7,
          provider: 'openrouter',
          model: spec.model ?? 'deepseek/deepseek-v4-flash',
          system_prompt: spec.systemPrompt ?? 'Find security issues.',
          strategy: 'single-pass',
          skills: (spec.skills ?? []).map((skill) => ({ ...skill, body: `Rule ${skill.name}.` })),
        },
        cases: cases.map((copy) => ({
          ...copy,
          input_diff: 'diff',
          pr_title: 'PR',
          pr_description: '',
          expectations: [],
          expect_no_findings: false,
          notes: null,
          source_finding_id: null,
          source_pr_id: null,
          created_at: daysAgo(60).toISOString(),
          updated_at: daysAgo(60).toISOString(),
        })),
        recall: metrics.recall,
        precision: metrics.precision,
        groundingPassRate: metrics.grounding,
        invalidCitations: metrics.invalid ?? 0,
        costUsd: spec.costUsd === undefined ? 0.01 : spec.costUsd,
        costPartial: spec.costPartial ?? false,
        startedAt: daysAgo(spec.daysAgo),
        finishedAt: spec.status === 'running' || spec.status === 'queued' ? null : daysAgo(spec.daysAgo),
      })
      .returning();
    const trialOf = new Map<string, number>();
    for (const [caseId, pass] of spec.results ?? []) {
      const trial = (trialOf.get(caseId) ?? 0) + 1;
      trialOf.set(caseId, trial);
      await db()
        .insert(t.evalRunResults)
        .values({
          runId: row!.id,
          caseId,
          caseName: cases.find((copy) => copy.id === caseId)?.name ?? 'case',
          trial,
          status: pass === null ? 'errored' : 'scored',
          error: pass === null ? 'The review failed' : null,
          expectations: [],
          keptFindings: [],
          droppedFindings: [],
          pass,
          costUsd: 0.001,
          durationMs: 10,
        });
    }
    return row!.id;
  };

  const get = (url: string) => app.inject({ method: 'GET', url });

  beforeAll(async () => {
    pg = await startPg();
    ({ workspaceId } = await seed(db()));
    const [foreign] = await db().insert(t.workspaces).values({ name: 'eval-reports-foreign' }).returning();
    foreignWorkspaceId = foreign!.id;
    app = await buildApp({
      config: loadConfig({ ...process.env, NODE_ENV: 'test' } as NodeJS.ProcessEnv),
      db: db(),
      overrides: {
        git: new MockGitClient(),
        github: new MockGitHubClient(),
        secrets: new MockSecretsProvider(),
        llm: { openrouter: new MockLLMProvider() },
      },
    });
  });

  afterAll(async () => {
    await app?.close();
    await pg?.stop();
  });

  const insertForeignAgent = async () => {
    const [row] = await db()
      .insert(t.agents)
      .values({ workspaceId: foreignWorkspaceId, name: 'Foreign', provider: 'openrouter', model: 'm', systemPrompt: 'p' })
      .returning();
    return row!.id;
  };

  describe('GET /agents/:id/eval-runs (AC-46, AC-47)', () => {
    let agentId: string;
    const ids: Record<string, string> = {};

    beforeAll(async () => {
      agentId = await insertAgent();
      const skill = 'skill-secrets';
      ids.old = await insertRun(agentId, { daysAgo: 40, skills: [{ id: skill, name: 'Secrets', version: 1 }] });
      ids.changed = await insertRun(agentId, { daysAgo: 20, skills: [{ id: skill, name: 'Secrets', version: 2 }] });
      ids.same = await insertRun(agentId, {
        daysAgo: 10,
        status: 'failed',
        failureReason: 'Interrupted',
        skills: [{ id: skill, name: 'Secrets', version: 2 }],
      });
      ids.newVersion = await insertRun(agentId, {
        daysAgo: 1,
        status: 'running',
        agentVersion: 8,
        skills: [{ id: skill, name: 'Secrets', version: 3 }],
      });
    });

    it('lists the runs of the last 30 days newest first, each with the asterisk of AC-47', async () => {
      const res = await get(`/agents/${agentId}/eval-runs?days=30`);
      expect(res.statusCode, res.body).toBe(200);
      const runs = EvalRun.array().parse(res.json());
      // The 40-day-old run is outside the period; the rest come newest first, of any status.
      expect(runs.map((run) => run.id)).toEqual([ids.newVersion, ids.same, ids.changed]);
      // Only the v7 run whose skill version differs from the previous v7 run (outside the period) is marked.
      expect(runs.map((run) => run.skills_changed_since_same_version)).toEqual([false, false, true]);
    });

    it('uses 30 days without a period, and 90 days when asked', async () => {
      const [standard, long] = await Promise.all([get(`/agents/${agentId}/eval-runs`), get(`/agents/${agentId}/eval-runs?days=90`)]);
      // The default period is 30 days (AC-61); 90 days reaches the oldest run.
      expect([standard.json().length, long.json().length]).toEqual([3, 4]);
    });

    it('carries the asterisk on a single run read too', async () => {
      const res = await get(`/eval-runs/${ids.changed}`);
      // GET /eval-runs/:id shows the same `v7*` as the history.
      expect(EvalRunDetail.parse(res.json()).skills_changed_since_same_version).toBe(true);
    });

    it('answers 422 for a period other than 7, 30 or 90 days, and 404 for an agent of another workspace', async () => {
      const foreignAgent = await insertForeignAgent();
      const [badPeriod, foreign] = await Promise.all([
        get(`/agents/${agentId}/eval-runs?days=14`),
        get(`/agents/${foreignAgent}/eval-runs`),
      ]);
      // The period is validated; an agent of another workspace is not found.
      expect([badPeriod.statusCode, foreign.statusCode]).toEqual([422, 404]);
    });
  });

  describe('GET /eval-runs/compare (AC-49..AC-52, AC-54, AC-56)', () => {
    let agentId: string;
    let baseId: string;
    let headId: string;
    let skillA: string;
    let skillB: string;
    let liveCase: string;
    const deletedCase = randomUUID();
    const headOnlyCase = randomUUID();

    beforeAll(async () => {
      agentId = await insertAgent({ model: 'current/model', systemPrompt: 'Current prompt.' });
      skillA = await insertSkill('Compare A', 1);
      skillB = await insertSkill('Compare B', 2);
      // The agent's links: B first, then A, both enabled; as the newer run used them.
      await db().insert(t.agentSkills).values([
        { agentId, skillId: skillB, order: 0, enabled: true },
        { agentId, skillId: skillA, order: 1, enabled: true },
      ]);
      liveCase = await insertCase(agentId, 'Renamed case');
      baseId = await insertRun(agentId, {
        daysAgo: 2,
        model: 'old/model',
        systemPrompt: 'Old prompt.',
        skills: [
          { id: skillA, name: 'Compare A', version: 1 },
          { id: skillB, name: 'Compare B', version: 1 },
        ],
        fingerprint: 'fp-111111',
        trials: 2,
        metrics: { recall: 0.5, precision: 1, grounding: 0.8, invalid: 2 },
        costUsd: 0.01,
        cases: [
          { id: liveCase, name: 'Old name' },
          { id: deletedCase, name: 'Deleted case' },
        ],
        results: [
          [liveCase, false],
          [liveCase, true],
          [deletedCase, true],
          [deletedCase, true],
        ],
      });
      headId = await insertRun(agentId, {
        daysAgo: 1,
        model: 'current/model',
        systemPrompt: 'Current prompt.',
        skills: [
          { id: skillB, name: 'Compare B', version: 2 },
          { id: skillA, name: 'Compare A', version: 1 },
        ],
        fingerprint: 'fp-222222',
        datasetNumber: 2,
        scoringRuleVersion: 'file-line-overlap/2',
        trials: 2,
        metrics: { recall: 0.75, precision: 0.5, grounding: 1, invalid: 0 },
        costUsd: null,
        cases: [
          { id: liveCase, name: 'Old name' },
          { id: headOnlyCase, name: 'Only head' },
        ],
        results: [
          [liveCase, true],
          [liveCase, true],
          [headOnlyCase, true],
          [headOnlyCase, null],
        ],
      });
    });

    it('shows the older run as the base whatever the query order, with deltas, warnings and changes', async () => {
      const res = await get(`/eval-runs/compare?base=${headId}&head=${baseId}`);
      expect(res.statusCode, res.body).toBe(200);
      const comparison = EvalComparison.parse(res.json());
      // AC-49: the older run comes first.
      expect([comparison.base.id, comparison.head.id]).toEqual([baseId, headId]);
      // AC-51, AC-52: different case sets and scoring rules make both warnings apply.
      expect([comparison.same_dataset, comparison.same_scoring_rule]).toEqual([false, false]);
      // AC-49: newer minus older; the unknown cost of the newer run gives no cost difference.
      expect(comparison.deltas.recall).toBeCloseTo(0.25, 10);
      expect(comparison.deltas.precision).toBeCloseTo(-0.5, 10);
      expect(comparison.deltas.grounding_pass_rate).toBeCloseTo(0.2, 10);
      expect([comparison.deltas.invalid_citations, comparison.deltas.cost_usd]).toEqual([-2, null]);
      // AC-49: B changed version and moved up; A moved down.
      expect(comparison.skills_changed).toEqual([
        { id: skillB, name: 'Compare B', base_version: 1, head_version: 2, base_position: 2, head_position: 1 },
        { id: skillA, name: 'Compare A', base_version: 1, head_version: 1, base_position: 1, head_position: 2 },
      ]);
      // AC-50: `1/2 → 2/2` under the current name; cases in one run only; a deleted case keeps its copied name.
      expect(comparison.case_changes).toEqual([
        { case_id: liveCase, case_name: 'Renamed case', base: { passed: 1, trials: 2 }, head: { passed: 2, trials: 2 } },
        { case_id: headOnlyCase, case_name: 'Only head', base: null, head: { passed: 1, trials: 2 } },
        { case_id: deletedCase, case_name: 'Deleted case', base: { passed: 2, trials: 2 }, head: null },
      ]);
      // AC-54: the newer run's configuration is the agent's current one; the older run's model differs.
      expect(comparison.promote).toEqual({ base: 'available', head: 'already_current' });
    });

    it('answers 422 for runs of two agents and for an id that is not a run id', async () => {
      const otherAgent = await insertAgent();
      const otherRun = await insertRun(otherAgent, { daysAgo: 1 });
      const [mixed, malformed] = await Promise.all([
        get(`/eval-runs/compare?base=${baseId}&head=${otherRun}`),
        get(`/eval-runs/compare?base=${baseId}&head=not-a-run`),
      ]);
      // Only runs of one agent are compared; a malformed id is a validation error.
      expect([mixed.statusCode, mixed.json().error.code, malformed.statusCode]).toEqual([422, 'different_agents', 422]);
    });

    it('answers 404 when one of the two runs belongs to another workspace', async () => {
      const foreignRun = await insertRun(await insertForeignAgent(), { daysAgo: 1 }, foreignWorkspaceId);
      const [foreignHead, unknown] = await Promise.all([
        get(`/eval-runs/compare?base=${baseId}&head=${foreignRun}`),
        get(`/eval-runs/compare?base=${randomUUID()}&head=${headId}`),
      ]);
      // A foreign or unknown run is not found, even beside a run of this workspace.
      expect([foreignHead.statusCode, unknown.statusCode]).toEqual([404, 404]);
    });

    it('marks both Promote buttons skill_missing once a skill the runs used is deleted', async () => {
      await db().delete(t.skills).where(eq(t.skills.id, skillA));
      const comparison = EvalComparison.parse((await get(`/eval-runs/compare?base=${baseId}&head=${headId}`)).json());
      // AC-56: both runs used skill A, which no longer exists.
      expect(comparison.promote).toEqual({ base: 'skill_missing', head: 'skill_missing' });
    });
  });

  describe('GET /agents/:id/eval-dashboard (AC-61..AC-67)', () => {
    let agentId: string;
    const ids: Record<string, string> = {};

    beforeAll(async () => {
      agentId = await insertAgent();
      ids.oldest = await insertRun(agentId, { daysAgo: 50, fingerprint: 'fp-xxxxxx', metrics: { recall: 0.9, precision: 0.9, grounding: 1 } });
      ids.previous = await insertRun(agentId, { daysAgo: 5, fingerprint: 'fp-xxxxxx', metrics: { recall: 0.8, precision: 0.9, grounding: 1 } });
      ids.otherSet = await insertRun(agentId, {
        daysAgo: 3,
        fingerprint: 'fp-yyyyyy',
        datasetNumber: 2,
        metrics: { recall: 0.1, precision: null, grounding: 0.5 },
      });
      ids.latest = await insertRun(agentId, {
        daysAgo: 1,
        fingerprint: 'fp-xxxxxx',
        agentVersion: 8,
        model: 'other/model',
        metrics: { recall: 0.8, precision: 0.87, grounding: 1 },
        costUsd: 0.02,
        trials: 3,
      });
    });

    it('shows the latest finished run, its comparable predecessor, the drop banner, the trend and the runs of the period', async () => {
      const res = await get(`/agents/${agentId}/eval-dashboard`);
      expect(res.statusCode, res.body).toBe(200);
      const dashboard = EvalAgentDashboard.parse(res.json());
      // AC-61: 30 days by default.
      expect(dashboard.period_days).toBe(30);
      // AC-67: the change is taken against the newest earlier run of the same case set, not the run just before.
      expect([dashboard.latest?.id, dashboard.previous_comparable?.id]).toEqual([ids.latest, ids.previous]);
      // AC-62: "Precision dropped 3 pts on v8", nothing else.
      expect(dashboard.alert).toEqual({ kind: 'drop', drops: [{ metric: 'precision', points: 3 }], agent_version: 8 });
      // AC-64: the period's finished runs in start order, with a gap for the null precision.
      expect(dashboard.trend.map((point) => [point.run_id, point.precision])).toEqual([
        [ids.previous, 0.9],
        [ids.otherSet, null],
        [ids.latest, 0.87],
      ]);
      // AC-65: a point carries the tooltip facts.
      expect(dashboard.trend[2]).toMatchObject({
        model: 'other/model',
        agent_version: 8,
        skills_changed_since_same_version: false,
        dataset_version: { number: 1, fingerprint: 'fp-xxxxxx' },
        scoring_rule_version: RULE,
        cost_usd: 0.02,
        trials: 3,
      });
      // AC-46: the period's runs, newest first.
      expect(dashboard.runs.map((run) => run.id)).toEqual([ids.latest, ids.otherSet, ids.previous]);
    });

    it('marks each trend point whose run cost is partial (AC-43, AC-65)', async () => {
      const partialAgent = await insertAgent({ name: 'Partial cost reviewer' });
      const partial = await insertRun(partialAgent, { daysAgo: 2, costUsd: 0.004, costPartial: true });
      const whole = await insertRun(partialAgent, { daysAgo: 1, costUsd: 0.006 });

      const res = await get(`/agents/${partialAgent}/eval-dashboard`);
      expect(res.statusCode, res.body).toBe(200);
      const trend = (res.json() as { trend: { run_id: string; cost_usd: number | null; cost_partial?: boolean }[] }).trend;
      // The tooltip can say "(partial)": the point carries its run's cost_partial next to the cost.
      expect(trend.map((point) => [point.run_id, point.cost_usd, point.cost_partial])).toEqual([
        [partial, 0.004, true],
        [whole, 0.006, false],
      ]);
    });

    it('plots the runs of 90 days when asked', async () => {
      const dashboard = EvalAgentDashboard.parse((await get(`/agents/${agentId}/eval-dashboard?days=90`)).json());
      // The 50-day-old run joins the trend.
      expect(dashboard.trend.map((point) => point.run_id)).toEqual([ids.oldest, ids.previous, ids.otherSet, ids.latest]);
    });

    it('shows the failure reason when the latest run failed, also while a new run is going', async () => {
      await insertRun(agentId, { daysAgo: 0.5, status: 'failed', failureReason: 'No case could be scored' });
      await insertRun(agentId, { daysAgo: 0.1, status: 'running' });
      const dashboard = EvalAgentDashboard.parse((await get(`/agents/${agentId}/eval-dashboard`)).json());
      // AC-63: the failed run is the newest ended run; the metric cards keep the latest finished run.
      expect([dashboard.alert, dashboard.latest?.id]).toEqual([{ kind: 'failed', reason: 'No case could be scored' }, ids.latest]);
    });

    it('answers 404 for an agent of another workspace and 422 for another period', async () => {
      const [foreign, badPeriod] = await Promise.all([
        get(`/agents/${await insertForeignAgent()}/eval-dashboard`),
        get(`/agents/${agentId}/eval-dashboard?days=1`),
      ]);
      // Workspace scoping and period validation.
      expect([foreign.statusCode, badPeriod.statusCode]).toEqual([404, 422]);
    });
  });

  describe('GET /eval-dashboard (AC-59)', () => {
    it('lists each agent with a case or a run, and the recent runs of the workspace newest first', async () => {
      const idle = await insertAgent({ name: 'Idle reviewer' });
      const withCase = await insertAgent({ model: 'case/model', enabled: false });
      await insertCase(withCase, 'Only a case');
      const withRuns = await insertAgent({ model: 'runs/model' });
      const older = await insertRun(withRuns, { daysAgo: 2, metrics: { recall: 0.4, precision: 1, grounding: 1 } });
      const failed = await insertRun(withRuns, { daysAgo: 1.5, status: 'failed', failureReason: 'Interrupted' });
      const newer = await insertRun(withRuns, { daysAgo: 1, metrics: { recall: null, precision: 1, grounding: 1 } });
      const outside = await insertRun(withRuns, { daysAgo: 8, metrics: { recall: 0.1, precision: 1, grounding: 1 } });
      const foreignRun = await insertRun(await insertForeignAgent(), { daysAgo: 0.2 }, foreignWorkspaceId);

      const res = await get('/eval-dashboard?days=7');
      expect(res.statusCode, res.body).toBe(200);
      const overview = EvalDashboardOverview.parse(res.json());
      const byId = new Map(overview.agents.map((agent) => [agent.agent_id, agent]));
      // An agent without cases or runs is not listed; a disabled agent with a case is.
      expect([byId.has(idle), byId.get(withCase)?.enabled, byId.get(withCase)?.latest]).toEqual([false, false, null]);
      // The agent's model, its latest run, and the recall of its finished runs in the 7-day period, oldest first.
      expect(byId.get(withRuns)).toMatchObject({ model: 'runs/model', latest: { id: newer }, recall_trend: [0.4, null] });
      const recent = overview.recent_runs.map((run) => run.id);
      // Recent runs: newest first, in the period, of this workspace only.
      expect(recent.filter((id) => [older, failed, newer, outside, foreignRun].includes(id))).toEqual([newer, failed, older]);
      const starts = overview.recent_runs.map((run) => Date.parse(run.started_at));
      expect(starts).toEqual([...starts].sort((a, b) => b - a));
    });

    it('gives each agent its latest succeeded run as latest_finished next to its newest run of any status', async () => {
      const running = await insertAgent({ name: 'Running now' });
      const succeeded = await insertRun(running, { daysAgo: 2, metrics: { recall: 0.75, precision: 1, grounding: 1 } });
      await insertRun(running, { daysAgo: 1.5, status: 'failed', failureReason: 'Interrupted' });
      const active = await insertRun(running, { daysAgo: 0.1, status: 'running' });
      const neverFinished = await insertAgent({ name: 'Never finished' });
      const onlyFailed = await insertRun(neverFinished, { daysAgo: 1, status: 'failed', failureReason: 'No case could be scored' });

      const res = await get('/eval-dashboard?days=7');
      expect(res.statusCode, res.body).toBe(200);
      const byId = new Map(
        (res.json() as { agents: { agent_id: string; latest: { id: string } | null; latest_finished: { id: string; metrics: { recall: number | null } } | null }[] }).agents.map(
          (agent) => [agent.agent_id, agent],
        ),
      );
      // The row's status comes from the newest run (running); its metrics from the latest succeeded run (recall 0.75).
      expect(byId.get(running)).toMatchObject({ latest: { id: active }, latest_finished: { id: succeeded, metrics: { recall: 0.75 } } });
      // An agent with no succeeded run has no latest_finished run.
      expect(byId.get(neverFinished)).toMatchObject({ latest: { id: onlyFailed }, latest_finished: null });
    });

    it('answers 422 for a period other than 7, 30 or 90 days', async () => {
      // The period is validated.
      expect((await get('/eval-dashboard?days=365')).statusCode).toBe(422);
    });
  });

  describe('GET /agents/:id/eval-cases latest_result (AC-57)', () => {
    it("gives each case its result in the agent's latest finished run", async () => {
      const agentId = await insertAgent();
      const [passing, failing, erroring, notRun] = await Promise.all(
        ['Passing', 'Failing', 'Erroring', 'Not run'].map((name) => insertCase(agentId, name)),
      );
      const copies = [passing, failing, erroring, notRun].map((id) => ({ id: id!, name: 'copy' }));
      await insertRun(agentId, { daysAgo: 3, cases: copies, results: [[notRun!, true], [passing!, false]] });
      await insertRun(agentId, { daysAgo: 2, cases: copies, results: [[passing!, true], [failing!, false], [erroring!, null]] });
      await insertRun(agentId, { daysAgo: 1, status: 'failed', failureReason: 'Interrupted', cases: copies, results: [[passing!, false]] });

      const res = await get(`/agents/${agentId}/eval-cases`);
      expect(res.statusCode, res.body).toBe(200);
      const results = Object.fromEntries(EvalCaseListItem.array().parse(res.json()).map((item) => [item.name, item.latest_result]));
      // The latest succeeded run decides; the newer failed run and the older run are not read.
      expect(results).toEqual({ Passing: 'passed', Failing: 'failed', Erroring: 'errored', 'Not run': 'not_run' });
    });
  });
});
