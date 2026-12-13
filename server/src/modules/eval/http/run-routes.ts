import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { EvalRun, EvalRunDetail, EvalRunStartInput } from '@devdigest/shared';
import { AppError, NotFoundError } from '../../../platform/errors.js';
import { IdParams } from '../../_shared/schemas.js';
import type { StoredRun, StoredRunDetail } from '../application/ports.js';
import type { EvalRunService, StartRunResult } from '../application/runs.js';

interface Options {
  runs: EvalRunService;
  workspaceId(request: FastifyRequest): Promise<string>;
}

/** Starting a run spends money on model calls (EP Non-functional, Rate limits). */
const START_RATE_LIMIT = { max: 10, timeWindow: '1 minute' };
const DEFAULT_TRIALS = 1;

/** The run as the API shows it: the configuration without the skill texts. */
export function toEvalRun(run: StoredRun): EvalRun {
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
    // The asterisk of AC-47 arrives with the run history (T11).
    skills_changed_since_same_version: false,
    metrics: run.metrics,
    progress: run.progress,
    cost_usd: run.cost_usd,
    cost_partial: run.cost_partial,
    started_at: run.started_at.toISOString(),
    finished_at: run.finished_at?.toISOString() ?? null,
    duration_ms: run.duration_ms,
  };
}

export function toEvalRunDetail(run: StoredRunDetail): EvalRunDetail {
  // Stored findings already passed the contract when they were read.
  return { ...toEvalRun(run), results: run.results as EvalRunDetail['results'] };
}

/** Maps a start result to the run, or throws the API error of EP API. */
function startedRun(result: StartRunResult): EvalRun {
  switch (result.kind) {
    case 'started':
      return toEvalRun(result.run);
    case 'not_found':
      throw new NotFoundError('Agent not found');
    case 'no_cases':
      throw new AppError('no_cases', 'Add an eval case first', 422);
    case 'run_active':
      throw new AppError('run_active', 'This agent already has an eval run in progress', 409);
  }
}

/**
 * Eval run routes (EP API). A start answers 202 with the queued run and
 * executes it in the background (AC-23). The trial count is parsed with the
 * shared contract, so anything but an integer from 1 to 5 answers 422
 * (AC-27). An agent or run of another workspace answers 404.
 */
export const runRoutes: FastifyPluginAsync<Options> = async (base, options) => {
  const app = base.withTypeProvider<ZodTypeProvider>();
  const { runs, workspaceId } = options;

  app.post(
    '/agents/:id/eval-runs',
    {
      // A POST without a body arrives as null.
      schema: { params: IdParams, body: EvalRunStartInput.nullish(), response: { 202: EvalRun } },
      config: { rateLimit: START_RATE_LIMIT },
    },
    async (req, reply) => {
      const trials = req.body?.trials ?? DEFAULT_TRIALS;
      const run = startedRun(await runs.start(await workspaceId(req), req.params.id, trials));
      return reply.status(202).send(run);
    },
  );

  app.get('/eval-runs/:id', { schema: { params: IdParams, response: { 200: EvalRunDetail } } }, async (req) => {
    const run = await runs.get(await workspaceId(req), req.params.id);
    if (!run) throw new NotFoundError('Eval run not found');
    return toEvalRunDetail(run);
  });
};
