import type { FastifyInstance } from 'fastify';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { EvalCase, EvalCaseListItem, EvalRun, EvalRunDetail, type EvalCaseInput } from '@devdigest/shared';
import { buildApp } from '../src/app.js';
import { MockGitClient, MockGitHubClient, MockLLMProvider, MockSecretsProvider } from '../src/adapters/mocks.js';
import * as t from '../src/db/schema.js';
import { seed } from '../src/db/seed.js';
import { loadConfig } from '../src/platform/config.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';

/**
 * The integration part of `pnpm verify:l06` (SPEC-2026-12-13-eval-pipeline,
 * AC-72): a fresh database gets every migration and the default seed, then the
 * eval case and run routes are called through `buildApp`. The provider is
 * `MockLLMProvider`, so no model call and no network access is made. Without
 * Docker the suite is reported as skipped.
 */

const suite = (await dockerAvailable()) ? describe : describe.skip;

/** `src/pay.ts`, new-side lines 1 to 3. */
const DIFF = [
  'diff --git a/src/pay.ts b/src/pay.ts',
  '--- a/src/pay.ts',
  '+++ b/src/pay.ts',
  '@@ -1,2 +1,3 @@',
  ' import { client } from "./client";',
  '+const key = "sk-fake-0000";',
  ' export const pay = client(key);',
].join('\n');

const REVIEW = {
  verdict: 'request_changes',
  summary: 'A key is committed.',
  score: 20,
  findings: [
    {
      id: 'f-1',
      severity: 'CRITICAL',
      category: 'security',
      title: 'Hard-coded API key',
      file: 'src/pay.ts',
      start_line: 2,
      end_line: 2,
      rationale: 'The key is in the source.',
      confidence: 0.9,
    },
    {
      id: 'f-2',
      severity: 'WARNING',
      category: 'security',
      title: 'Outside the diff',
      file: 'src/pay.ts',
      start_line: 90,
      end_line: 90,
      rationale: 'Not in a hunk.',
      confidence: 0.5,
    },
  ],
};

suite('eval pipeline (verify:l06)', () => {
  let pg: PgFixture;
  let app: FastifyInstance;
  let workspaceId: string;
  const llm = new MockLLMProvider('openai', { structured: REVIEW });

  const waitForEnd = async (runId: string): Promise<EvalRunDetail> => {
    let detail: EvalRunDetail | undefined;
    await vi.waitFor(
      async () => {
        detail = EvalRunDetail.parse((await app.inject({ method: 'GET', url: `/eval-runs/${runId}` })).json());
        // The run has ended.
        expect(['succeeded', 'failed']).toContain(detail.status);
      },
      { timeout: 15_000, interval: 25 },
    );
    return detail!;
  };

  beforeAll(async () => {
    pg = await startPg();
    ({ workspaceId } = await seed(pg.handle.db));
    app = await buildApp({
      config: loadConfig({ ...process.env, NODE_ENV: 'test' } as NodeJS.ProcessEnv),
      db: pg.handle.db,
      overrides: {
        git: new MockGitClient(),
        github: new MockGitHubClient(),
        secrets: new MockSecretsProvider(),
        llm: { openrouter: llm, openai: llm, anthropic: llm },
      },
    });
  });

  afterAll(async () => {
    await app?.close();
    await pg?.stop();
  });

  it('saves a case, runs it, and scores the run from the stub model answer', async () => {
    const [agent] = await pg.handle.db
      .insert(t.agents)
      .values({ workspaceId, name: 'Pipeline Reviewer', provider: 'openrouter', model: 'stub-model', systemPrompt: 'Find secrets.' })
      .returning();
    const input: EvalCaseInput = {
      name: 'Committed key',
      input_diff: DIFF,
      pr_title: 'Add payments',
      pr_description: 'Adds the payments client.',
      expectations: [{ kind: 'must_find', file: 'src/pay.ts', start_line: 2, end_line: 2 }],
      expect_no_findings: false,
    };

    const created = await app.inject({ method: 'POST', url: `/agents/${agent!.id}/eval-cases`, payload: input });
    // The case is saved through the case route.
    expect(created.statusCode, created.body).toBe(201);
    const saved = EvalCase.parse(created.json());
    const listed = await app.inject({ method: 'GET', url: `/agents/${agent!.id}/eval-cases` });
    // The agent's case list holds it.
    expect(listed.json().map((item: EvalCaseListItem) => item.id)).toEqual([saved.id]);

    const started = await app.inject({ method: 'POST', url: `/agents/${agent!.id}/eval-runs`, payload: { trials: 2 } });
    // The run starts queued.
    expect(started.statusCode, started.body).toBe(202);
    const run = EvalRun.parse(started.json());
    expect(run).toMatchObject({ status: 'queued', trials: 2, case_count: 1, dataset_version: { number: 1 } });

    const detail = await waitForEnd(run.id);
    // Both case-trials found the expectation; the finding outside the hunk is an invalid citation.
    expect(detail).toMatchObject({
      status: 'succeeded',
      progress: { done: 2, total: 2 },
      metrics: {
        recall: 1,
        precision: 1,
        grounding_pass_rate: 0.5,
        invalid_citations: 2,
        case_trials_passed: 2,
        case_trials_scored: 2,
        case_trials_errored: 0,
      },
      cost_partial: false,
    });
    // The cost is the sum of the two stub calls.
    expect(detail.cost_usd).toBeCloseTo(0.002, 10);
    // Each case-trial keeps its expectation outcome and its kept and dropped findings.
    expect(detail.results[0]).toMatchObject({
      case_id: saved.id,
      status: 'scored',
      pass: true,
      expectations: [{ outcome: 'found' }],
      kept_findings: [{ id: 'f-1' }],
      dropped_findings: [{ finding: { id: 'f-2' } }],
    });
  });

  it('runs every seeded Security Reviewer case', async () => {
    const [agent] = await pg.handle.db
      .select({ id: t.agents.id })
      .from(t.agents)
      .where(and(eq(t.agents.workspaceId, workspaceId), eq(t.agents.name, 'Security Reviewer')));

    const started = await app.inject({ method: 'POST', url: `/agents/${agent!.id}/eval-runs` });
    // The seeded agent's run starts with all its seeded cases.
    expect(started.statusCode, started.body).toBe(202);
    const run = EvalRun.parse(started.json());
    expect(run.case_count).toBeGreaterThanOrEqual(8);

    const detail = await waitForEnd(run.id);
    // Every seeded case was executed and scored.
    expect(detail).toMatchObject({ status: 'succeeded', progress: { done: run.case_count, total: run.case_count } });
    expect(detail.metrics.case_trials_scored).toBe(run.case_count);
  });
});
