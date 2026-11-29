import type { FastifyPluginAsync } from 'fastify';
import { OctokitGitHubClient } from '../../adapters/github/octokit.js';
import { createPullImport } from '../pulls/infrastructure/import-pull.js';
import { resolveFeatureModel } from '../settings/feature-models.js';
import { createIntentLaunch, readPullIntent } from './application/intent-launch.js';
import { classifyIntent } from './infrastructure/intent-classifier.js';
import { digest } from './infrastructure/intent-fingerprint.js';
import { createIntentSourceReader } from './infrastructure/intent-sources.js';
import { IntentStore } from './infrastructure/intent-store.js';
import { createReviewQueue } from './repository/run.repo.js';
import reviewsRoutes from './routes.js';
import { ReviewService } from './service.js';

export const reviews: FastifyPluginAsync = async (app) => {
  const { container } = app;
  const store = new IntentStore(container.db);
  const importer = createPullImport(container.db);
  const publicGitHub = new OctokitGitHubClient();
  const launch = createIntentLaunch({
    resolveClassifier: async (workspaceId) => {
      const { provider, model } = await resolveFeatureModel(container, workspaceId, 'review_intent');
      return {
        provider, model,
        getClassifier: async () => {
          const llm = await container.llm(provider);
          return (input) => classifyIntent(llm, model, input);
        },
      };
    },
    sourceReader: (context) => createIntentSourceReader(context, container.git, () => container.github(), publicGitHub),
    cache: (workspaceId, prId) => store.cache(workspaceId, prId),
    finish: (...args) => store.finish(...args),
    hash: digest,
  });
  await app.register(reviewsRoutes, {
    service: new ReviewService(container, createReviewQueue(container.db), launch, async ({ workspaceId, prId, number, repo }) => {
      const github = await container.github();
      const order = await importer.begin();
      await importer.detail(workspaceId, prId, await github.getPullRequest(repo, number), order);
    }),
    readIntent: async (workspaceId: string, prId: string) => readPullIntent(await store.find(workspaceId, prId)),
  });
};
