import type { FastifyPluginAsync } from 'fastify';
import { getContext } from '../_shared/context.js';
import { createGetBlastRadius } from './application/get-blast-radius.js';
import { blastRoutes } from './http/routes.js';
import { blastPullStore } from './infrastructure/pull-store.js';

export const blast: FastifyPluginAsync = async (app) => {
  const { container } = app;
  const getBlastRadius = createGetBlastRadius({
    loadPull: blastPullStore(container.db),
    getIndexState: (repoId) => container.repoIntel.getIndexState(repoId),
    getBlastRadius: (repoId, changedFiles) => container.repoIntel.getBlastRadius(repoId, changedFiles),
  }, { repoIntelEnabled: container.config.repoIntelEnabled });

  await app.register(blastRoutes, {
    getBlastRadius,
    workspaceId: async (request) => (await getContext(container, request)).workspaceId,
  });
};
