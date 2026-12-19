import { createHash } from 'node:crypto';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { parseUnifiedDiff } from '../../adapters/git/diff-parser.js';
import { getContext } from '../_shared/context.js';
import { createAgentConfigPromoter } from '../agents/infrastructure/promote-store.js';
import { AgentsRepository } from '../agents/repository.js';
import { EvalCaseService } from './application/cases.js';
import { EvalCaseDraftService } from './application/draft.js';
import type { EvalAgentReader } from './application/ports.js';
import { EvalPromoteService } from './application/promote.js';
import { EvalRunPlanService } from './application/run-plan.js';
import { EvalReportService } from './application/reports.js';
import { EvalRunService } from './application/runs.js';
import { EvalTrialService } from './application/trial.js';
import { caseRoutes } from './http/case-routes.js';
import { reportRoutes } from './http/report-routes.js';
import { runRoutes } from './http/run-routes.js';
import { DrizzleEvalCaseStore } from './infrastructure/case-store.js';
import { DrizzleFindingSource } from './infrastructure/finding-source.js';
import { readAgentRunConfig } from './infrastructure/agent-config-reader.js';
import { createReviewEngine } from './infrastructure/review-engine.js';
import { DrizzleRunPlanReader } from './infrastructure/run-plan-reader.js';
import { DrizzleEvalReportReader, DrizzleEvalRunStore } from './infrastructure/run-store.js';

/** How long shutdown waits for a case-trial in flight; under Fastify's 10 s plugin timeout. */
const CLOSE_WAIT_MS = 5_000;

/**
 * Wires the eval pipeline module (SPEC-2026-12-13-eval-pipeline). Agents are
 * read through the agents module's repository, and findings, pull requests
 * and their diffs through the reviews module's data (spec, Module
 * interactions). Pasted diffs are parsed by the same parser the review runs use.
 *
 * Runs execute in the background of this app instance, started with `void`
 * from their route, not through `container.jobs` (server INSIGHTS
 * 2026-12-08). Runs left queued or running by a stopped API are marked
 * interrupted before the routes accept requests (AC-34).
 */
export const evals: FastifyPluginAsync = async (app) => {
  const { container } = app;
  const { db } = container;
  const agents = new AgentsRepository(db);

  const agentReader: EvalAgentReader = {
    exists: async (workspaceId, agentId) => (await agents.getById(workspaceId, agentId)) !== undefined,
  };
  const store = new DrizzleEvalCaseStore(db);
  // Findings, pull requests and diffs are read through the reviews module's data (spec, Module interactions).
  const findings = new DrizzleFindingSource(db, () => container.git);

  const clock = { now: () => new Date() };
  // History, comparison and dashboards (T11); also each case's latest result (AC-57).
  const reports = new EvalReportService({ reader: new DrizzleEvalReportReader(db), clock });
  const cases = new EvalCaseService({ store, results: reports, agents: agentReader, findings, parseDiff: parseUnifiedDiff });
  const drafts = new EvalCaseDraftService({ findings, agents: agentReader, store, parseDiff: parseUnifiedDiff });

  const runStore = new DrizzleEvalRunStore(db);
  const runs = new EvalRunService({
    store: runStore,
    // The provider is resolved per run from its copied configuration (AC-31).
    engine: createReviewEngine((provider) => container.llm(provider)),
    clock,
    hash: (text) => createHash('sha256').update(text).digest('hex'),
    log: app.log,
  });
  // Estimates and "Run all agents" (AC-22, AC-60); each started run goes through the ordinary start.
  const plan = new EvalRunPlanService({ reader: new DrizzleRunPlanReader(db), runs });
  // Trial runs use the agent's current configuration, read as a run start reads it (AC-20, AC-21).
  const trials = new EvalTrialService({
    configs: { current: async (ws, agentId) => (await readAgentRunConfig(db, ws, agentId))?.config },
    cases: store,
    runner: runs,
    parseDiff: parseUnifiedDiff,
  });

  // Promote goes through the agents module's atomic operation (AC-53, spec Module interactions).
  const promotions = new EvalPromoteService({ runs: runStore, agents: createAgentConfigPromoter(db) });

  // AC-34: a fresh process has no runs of its own yet, so every queued or
  // running run was left by a stopped API. Non-fatal like the review run
  // reaper in `buildApp`: the API still starts when the database is down.
  // Skipped under NODE_ENV=test unless the config opts in, so a test app
  // pointed at the dev database does not end the dev API's runs.
  if (container.config.evalInterruptedSweep) {
    try {
      const interrupted = await runs.sweepInterrupted();
      if (interrupted > 0) app.log.info({ interrupted }, 'marked interrupted eval runs on boot');
    } catch (error) {
      app.log.warn({ error: (error as Error).name }, 'marking interrupted eval runs failed (non-fatal)');
    }
  }

  // Stop runs and trial runs before their next model call and wait briefly
  // for the one in flight before the database pool closes. `preClose`, not `onClose`: the
  // pool-close hook of `buildApp` runs first among onClose hooks (server
  // INSIGHTS 2026-12-08).
  app.addHook('preClose', async () => {
    runs.close();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bound = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, CLOSE_WAIT_MS);
    });
    try {
      await Promise.race([runs.idle(), bound]);
    } finally {
      clearTimeout(timer);
    }
  });

  const workspaceId = async (request: FastifyRequest) => (await getContext(container, request)).workspaceId;
  await app.register(caseRoutes, { cases, drafts, trials, workspaceId });
  await app.register(runRoutes, { runs, plan, reports, workspaceId });
  await app.register(reportRoutes, { reports, promotions, workspaceId });
};
