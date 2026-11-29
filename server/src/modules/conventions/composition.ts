import type { FastifyPluginAsync } from 'fastify';
import { getContext } from '../_shared/context.js';
import { resolveFeatureModel } from '../settings/feature-models.js';
import { ConventionScanner } from './application/conventions.js';
import { conventionRoutes } from './http/routes.js';
import { ConventionsRepository } from './infrastructure/conventions-repository.js';
import { extractConventions } from './infrastructure/generator.js';
import { readSamples } from './infrastructure/samples.js';

export const conventions: FastifyPluginAsync = async (app) => {
  const { container } = app;
  const store = new ConventionsRepository(container.db);
  const scanner = new ConventionScanner(store, {
    sample: (repoId, checkout) => readSamples(
      container.git, () => container.repoIntel.getConventionSamples(repoId, 12), checkout,
    ),
    extract: async (workspaceId, files) => {
      const { provider, model } = await resolveFeatureModel(container, workspaceId, 'conventions');
      const llm = await container.llm(provider);
      return extractConventions(llm, model, files);
    },
  });

  await app.register(conventionRoutes, {
    store,
    scanner,
    createSkill: (scope, draft) => store.createSkill(scope, draft),
    workspaceId: async (request) => (await getContext(container, request)).workspaceId,
  });
};
