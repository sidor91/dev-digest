import type { FastifyBaseLogger, FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { MultiRunLatest, MultiRunLaunchRequest, MultiRunLaunchResponse, MultiRunRead } from '@devdigest/shared';
import { AppError, NotFoundError } from '../../../platform/errors.js';
import { IdParams } from '../../_shared/schemas.js';
import type { MultiRunLatestResult, MultiRunLaunchResult, MultiRunView } from '../application/multi-run.js';

interface Options {
  workspaceId(request: FastifyRequest): Promise<string>;
  launch(input: { workspaceId: string; prId: string; agentIds: string[] }, log: FastifyBaseLogger): Promise<MultiRunLaunchResult>;
  read(workspaceId: string, id: string, log: FastifyBaseLogger): Promise<MultiRunView<object> | undefined>;
  latest(workspaceId: string, prId: string): Promise<MultiRunLatestResult>;
}

const PR_NOT_FOUND = 'Pull request not found';

/**
 * Multi-run routes (spec SPEC-2026-12-17-multi-agent-review, Module interactions):
 *   POST /pulls/:id/multi-agent-run         launch; 400 invalid_run_request, 404 agent or pull request, 429
 *   GET  /multi-agent-runs/:id               columns, clusters with takes, totals; 404 also for a non-UUID id
 *   GET  /pulls/:id/multi-agent-runs/latest  the newest multi-run's id, or 404
 */
export const multiRunRoutes: FastifyPluginAsync<Options> = async (base, options) => {
  const app = base.withTypeProvider<ZodTypeProvider>();
  const { workspaceId, launch, read, latest } = options;

  // Each launch can start several paid model runs, so it has its own tight
  // limit, like POST /pulls/:id/review (AC-8). The body is parsed here, not
  // by a route schema, so a missing or empty list answers 400 (AC-3).
  app.post(
    '/pulls/:id/multi-agent-run',
    {
      schema: { params: IdParams, response: { 200: MultiRunLaunchResponse } },
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    },
    async (req) => {
      const body = MultiRunLaunchRequest.safeParse(req.body ?? {});
      if (!body.success) throw new AppError('invalid_run_request', 'Provide agent_ids with 1 to 50 agent ids', 400);
      const result = await launch({ workspaceId: await workspaceId(req), prId: req.params.id, agentIds: body.data.agent_ids }, req.log);
      switch (result.kind) {
        case 'agent_not_found':
          throw new NotFoundError('Agent not found');
        case 'pull_not_found':
          throw new NotFoundError(PR_NOT_FOUND);
        case 'launched':
          return { id: result.launch.multiRunId, pr_id: req.params.id, runs: result.launch.runs };
      }
    },
  );

  // The id is a plain string so a malformed one answers 404, not 422 (AC-19).
  // The read is mapped to the wire contract here, which also drops any field
  // the contract does not name.
  app.get(
    '/multi-agent-runs/:id',
    { schema: { params: z.object({ id: z.string() }) } },
    async (req) => {
      const result = await read(await workspaceId(req), req.params.id, req.log);
      if (!result) throw new NotFoundError('Multi-run not found');
      return MultiRunRead.parse(result);
    },
  );

  app.get(
    '/pulls/:id/multi-agent-runs/latest',
    { schema: { params: IdParams, response: { 200: MultiRunLatest } } },
    async (req) => {
      const result = await latest(await workspaceId(req), req.params.id);
      if (result.kind === 'pull_not_found') throw new NotFoundError(PR_NOT_FOUND);
      if (result.kind === 'none') throw new NotFoundError('Multi-run not found');
      return { id: result.id };
    },
  );
};
