import type { FastifyPluginAsync } from 'fastify';
import type { Container } from '../../platform/container.js';
import { getContext } from '../_shared/context.js';
import { createGetBlastRadius } from './application/get-blast-radius.js';
import { blastRoutes } from './http/routes.js';
import { blastPullStore } from './infrastructure/pull-store.js';

/**
 * The blast radius read, wired from the container: the blast route serves it,
 * and the PR Brief composition reads it the same way, from stored data only.
 */
export function createBlastRadiusReader(container: Container) {
  return createGetBlastRadius({
    loadPull: blastPullStore(container.db),
    getIndexState: (repoId) => container.repoIntel.getIndexState(repoId),
    getBlastRadius: (repoId, changedFiles) => container.repoIntel.getBlastRadius(repoId, changedFiles),
  }, { repoIntelEnabled: container.config.repoIntelEnabled });
}

export const blast: FastifyPluginAsync = async (app) => {
  const { container } = app;
  const getBlastRadius = createBlastRadiusReader(container);

  await app.register(blastRoutes, {
    getBlastRadius,
    workspaceId: async (request) => (await getContext(container, request)).workspaceId,
  });
};
