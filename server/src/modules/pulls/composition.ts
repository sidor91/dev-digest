import type { FastifyPluginAsync } from 'fastify';
import { createPullImport } from './infrastructure/import-pull.js';
import pullsRoutes from './routes.js';

export const pulls: FastifyPluginAsync = async (app) => {
  await app.register(pullsRoutes, { importer: createPullImport(app.container.db) });
};
