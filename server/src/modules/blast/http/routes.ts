import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { BlastRadius } from '@devdigest/shared';
import { NotFoundError } from '../../../platform/errors.js';
import { IdParams } from '../../_shared/schemas.js';
import type { BlastRadiusRead } from '../application/get-blast-radius.js';

interface Options {
  getBlastRadius(workspaceId: string, prId: string): Promise<BlastRadiusRead | undefined>;
  workspaceId(request: FastifyRequest): Promise<string>;
}

export const blastRoutes: FastifyPluginAsync<Options> = async (base, { getBlastRadius, workspaceId }) => {
  const app = base.withTypeProvider<ZodTypeProvider>();

  app.get('/pulls/:id/blast', { schema: { params: IdParams, response: { 200: BlastRadius } } }, async (req) => {
    const read = await getBlastRadius(await workspaceId(req), req.params.id);
    if (!read) throw new NotFoundError('Pull request not found');
    // Only a non-degraded map was read from the ready stored index;
    // a degraded one came from the fallback or an incomplete index.
    if (read.radius.degraded) {
      req.log.info(
        {
          reason: read.radius.reason,
          indexStatus: read.index.status,
          indexedSha: read.index.lastIndexedSha,
          callers: read.callers,
        },
        'blast radius degraded',
      );
    } else {
      req.log.info(
        { indexStatus: read.index.status, indexedSha: read.index.lastIndexedSha, callers: read.callers },
        'blast radius read from the ready index',
      );
    }
    return read.radius;
  });
};
