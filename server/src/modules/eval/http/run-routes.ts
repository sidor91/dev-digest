import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  EvalRun,
  EvalRunAllInput,
  EvalRunAllResponse,
  EvalRunDetail,
  EvalRunEstimate,
  EvalRunStartInput,
} from '@devdigest/shared';
import { AppError, NotFoundError } from '../../../platform/errors.js';
import { IdParams } from '../../_shared/schemas.js';
import type { StoredRun, StoredRunDetail } from '../application/ports.js';
import type { EvalReportService, FlaggedRun } from '../application/reports.js';
import type { EvalRunPlanService } from '../application/run-plan.js';
import type { EvalRunService, StartRunResult } from '../application/runs.js';

interface Options {
  runs: EvalRunService;
  plan: EvalRunPlanService;
  /** Gives each run the asterisk of AC-47. */
  reports: EvalReportService;
  workspaceId(request: FastifyRequest): Promise<string>;
}

/**
 * Starting a run, or one per agent with "Run all agents", spends money on
 * model calls (EP Non-functional, Rate limits).
 */
const START_RATE_LIMIT = { max: 10, timeWindow: '1 minute' };
const DEFAULT_TRIALS = 1;
const AGENT_NOT_FOUND = 'Agent not found';

/** `?trials=` of an estimate: an integer from 1 to 5, one when absent (AC-27 range). */
const EstimateQuery = z.object({ trials: z.coerce.number().int().min(1).max(5).default(DEFAULT_TRIALS) });

/** The run as the API shows it: the configuration without the skill texts, with the asterisk of AC-47. */
export function toEvalRun(run: FlaggedRun): EvalRun {
  return {
    id: run.id,
    agent_id: run.agent_id,
    agent_name: run.agent_name,
    status: run.status,
    failure_reason: run.failure_reason,
    trials: run.trials,
    dataset_version: run.dataset,
    case_count: run.case_count,
    scoring_rule_version: run.scoring_rule_version,
    config: {
      ...run.config,
      skills: run.config.skills.map(({ id, name, version }) => ({ id, name, version })),
    },
    skills_changed_since_same_version: run.skills_changed_since_same_version,
    metrics: run.metrics,
    progress: run.progress,
    cost_usd: run.cost_usd,
    cost_partial: run.cost_partial,
    started_at: run.started_at.toISOString(),
    finished_at: run.finished_at?.toISOString() ?? null,
    duration_ms: run.duration_ms,
  };
}

export function toEvalRunDetail(run: FlaggedRun<StoredRunDetail>): EvalRunDetail {
  // Stored findings already passed the contract when they were read.
  return { ...toEvalRun(run), results: run.results as EvalRunDetail['results'] };
}

/** Maps a start result to the stored run, or throws the API error of EP API. */
function startedRun(result: StartRunResult): StoredRun {
  switch (result.kind) {
    case 'started':
      return result.run;
    case 'not_found':
      throw new NotFoundError(AGENT_NOT_FOUND);
    case 'no_cases':
      throw new AppError('no_cases', 'Add an eval case first', 422);
    case 'run_active':
      throw new AppError('run_active', 'This agent already has an eval run in progress', 409);
  }
}

/**
 * Eval run routes (EP API). A start answers 202 with the queued run and
 * executes it in the background (AC-23); "Run all agents" starts one such
 * run per enabled agent (AC-60). The trial count is parsed with the shared
 * contract, so anything but an integer from 1 to 5 answers 422 (AC-27). An
 * agent or run of another workspace answers 404.
 */
export const runRoutes: FastifyPluginAsync<Options> = async (base, options) => {
  const app = base.withTypeProvider<ZodTypeProvider>();
  const { runs, plan, reports, workspaceId } = options;

  // AC-22: what a run of the agent would make and cost, shown before it starts.
  app.get(
    '/agents/:id/eval-runs/estimate',
    { schema: { params: IdParams, querystring: EstimateQuery, response: { 200: EvalRunEstimate } } },
    async (req) => {
      const estimate = await plan.estimate(await workspaceId(req), req.params.id, req.query.trials);
      if (!estimate) throw new NotFoundError(AGENT_NOT_FOUND);
      return estimate;
    },
  );

  // AC-22: the same over the agents "Run all agents" would start.
  app.get(
    '/eval-runs/all/estimate',
    { schema: { querystring: EstimateQuery, response: { 200: EvalRunEstimate } } },
    async (req) => plan.estimateAll(await workspaceId(req), req.query.trials),
  );

  // AC-60: one run per enabled agent with cases and no active run; the others are reported.
  app.post(
    '/eval-runs/all',
    {
      // A POST without a body arrives as null.
      schema: { body: EvalRunAllInput.nullish(), response: { 202: EvalRunAllResponse } },
      config: { rateLimit: START_RATE_LIMIT },
    },
    async (req, reply) => {
      const trials = req.body?.trials ?? DEFAULT_TRIALS;
      const ws = await workspaceId(req);
      const { started, skipped } = await plan.runAll(ws, trials);
      const flagged = await reports.flag(ws, started);
      return reply.status(202).send({ started: flagged.map(toEvalRun), skipped });
    },
  );

  app.post(
    '/agents/:id/eval-runs',
    {
      // A POST without a body arrives as null.
      schema: { params: IdParams, body: EvalRunStartInput.nullish(), response: { 202: EvalRun } },
      config: { rateLimit: START_RATE_LIMIT },
    },
    async (req, reply) => {
      const trials = req.body?.trials ?? DEFAULT_TRIALS;
      const ws = await workspaceId(req);
      const run = startedRun(await runs.start(ws, req.params.id, trials));
      const [flagged] = await reports.flag(ws, [run]);
      return reply.status(202).send(toEvalRun(flagged!));
    },
  );

  app.get('/eval-runs/:id', { schema: { params: IdParams, response: { 200: EvalRunDetail } } }, async (req) => {
    const ws = await workspaceId(req);
    const run = await runs.get(ws, req.params.id);
    if (!run) throw new NotFoundError('Eval run not found');
    const [flagged] = await reports.flag(ws, [run]);
    return toEvalRunDetail(flagged!);
  });
};
