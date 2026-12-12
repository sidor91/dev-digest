import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { OnboardingGenerateAccepted, OnboardingTourState, type OnboardingAvailabilityReason } from '@devdigest/shared';
import { AppError, NotFoundError } from '../../../platform/errors.js';
import { IdParams } from '../../_shared/schemas.js';
import type { StartGenerationResult, TourScope, TourState } from '../application/onboarding-tour.js';

interface Options {
  readTour(scope: TourScope): Promise<TourState | undefined>;
  startGeneration(scope: TourScope): Promise<StartGenerationResult>;
  workspaceId(request: FastifyRequest): Promise<string>;
}

/** The 409 message of each availability reason; the code is the reason itself. */
const UNAVAILABLE_MESSAGES: Readonly<Record<OnboardingAvailabilityReason, string>> = {
  not_cloned: 'The repository has no local copy yet. Clone it before generating a tour.',
  repo_intel_off: 'Repository indexing is turned off, so a tour cannot be generated.',
  not_indexed: 'The repository is not indexed yet. Wait for indexing to finish.',
  index_failed: 'The last indexing of the repository failed. Reindex it before generating a tour.',
  index_incomplete: 'The repository index is incomplete. Reindex it before generating a tour.',
};

function serializeState(state: TourState): OnboardingTourState {
  return {
    availability: { can_generate: state.availability.canGenerate, reason: state.availability.reason },
    generation: state.generation,
    out_of_date: state.outOfDate,
    tour: state.tour,
  };
}

/**
 * The Onboarding Tour routes. GET reads the stored tour and state only; POST
 * starts one background generation and answers 202 at once (also while one
 * is already running), 409 with the availability reason, or 404. The POST
 * rate limit is per client, as on the conventions scan.
 */
export const onboardingRoutes: FastifyPluginAsync<Options> = async (base, options) => {
  const app = base.withTypeProvider<ZodTypeProvider>();
  const { readTour, startGeneration, workspaceId } = options;
  const path = '/repos/:id/onboarding-tour';

  app.get(path, { schema: { params: IdParams, response: { 200: OnboardingTourState } } }, async (req) => {
    const state = await readTour({ workspaceId: await workspaceId(req), repoId: req.params.id });
    if (!state) throw new NotFoundError('Repository not found');
    return serializeState(state);
  });

  app.post(
    `${path}/generate`,
    {
      schema: { params: IdParams, response: { 202: OnboardingGenerateAccepted } },
      config: { rateLimit: { max: 6, timeWindow: '1 minute' } },
    },
    async (req, reply) => {
      const result = await startGeneration({ workspaceId: await workspaceId(req), repoId: req.params.id });
      if (result.kind === 'not_found') throw new NotFoundError('Repository not found');
      if (result.kind === 'unavailable') {
        throw new AppError(result.reason, UNAVAILABLE_MESSAGES[result.reason], 409);
      }
      return reply.code(202).send({ generation: result.generation });
    },
  );
};
