import type { FastifyPluginAsync } from 'fastify';
import { createPullImport } from '../pulls/infrastructure/import-pull.js';
import pollingRoutes from './routes.js';

export const polling: FastifyPluginAsync = async (app) => {
  await app.register(pollingRoutes, { importer: createPullImport(app.container.db) });
};
