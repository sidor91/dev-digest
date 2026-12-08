import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { PrBriefState } from '@devdigest/shared';
import { AppError, NotFoundError } from '../../../platform/errors.js';
import { IdParams } from '../../_shared/schemas.js';
import { BRIEF_ERROR_MESSAGES, type BriefFailureCode } from '../application/ports.js';
import type { BriefScope, BriefState, GenerateBriefResult } from '../application/pr-brief.js';

interface Options {
  readBrief(scope: BriefScope): Promise<BriefState | undefined>;
  generate(scope: BriefScope): Promise<GenerateBriefResult>;
  workspaceId(request: FastifyRequest): Promise<string>;
}

/** The HTTP status of each generation failure (plan D10); the client keys its message on the code. */
const FAILURE_STATUS: Readonly<Record<BriefFailureCode, number>> = {
  missing_api_key: 400,
  provider_error: 502,
  timeout: 504,
  invalid_output: 502,
  internal: 500,
};

const PR_NOT_FOUND = 'Pull request not found';

/**
 * The PR Brief routes (plan D10). GET reads the stored brief and the state
 * only, with no model or external call (AC-12). POST, with no body, generates
 * a brief and waits for it (spec, Non-functional): 200 with the new state, 404
 * for an unknown or foreign pull request (AC-22), 409 `already_generating`
 * (AC-18), and each failure as the API error envelope with its fixed message
 * (AC-20, AC-21). The POST rate limit is per client (AC-19).
 */
export const briefRoutes: FastifyPluginAsync<Options> = async (base, options) => {
  const app = base.withTypeProvider<ZodTypeProvider>();
  const { readBrief, generate, workspaceId } = options;
  const path = '/pulls/:id/brief';

  app.get(path, { schema: { params: IdParams, response: { 200: PrBriefState } } }, async (req) => {
    const state = await readBrief({ workspaceId: await workspaceId(req), prId: req.params.id });
    if (!state) throw new NotFoundError(PR_NOT_FOUND);
    return state;
  });

  app.post(
    path,
    {
      schema: { params: IdParams, response: { 200: PrBriefState } },
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    },
    async (req) => {
      const result = await generate({ workspaceId: await workspaceId(req), prId: req.params.id });
      switch (result.kind) {
        case 'generated':
          return result.state;
        case 'not_found':
          throw new NotFoundError(PR_NOT_FOUND);
        case 'already_generating':
          throw new AppError('already_generating', BRIEF_ERROR_MESSAGES.already_generating, 409);
        case 'failed':
          throw new AppError(result.failure.code, result.failure.message, FAILURE_STATUS[result.failure.code]);
      }
    },
  );
};
