import { access } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyPluginAsync } from 'fastify';
import { getContext } from '../_shared/context.js';
import { MAX_INDEXED_FILES } from '../repo-intel/constants.js';
import { resolveFeatureModel } from '../settings/feature-models.js';
import { OnboardingTourService } from './application/onboarding-tour.js';
import type { TourRepo } from './application/ports.js';
import { onboardingRoutes } from './http/routes.js';
import { createCheckoutReader } from './infrastructure/checkout-reader.js';
import { createTourPromptBuilder } from './infrastructure/prompt.js';
import { DrizzleTourStore } from './infrastructure/tour-store.js';
import { classifyGenerationError, createTourWriter } from './infrastructure/tour-writer.js';

/**
 * Wires the Onboarding Tour. Generation starts only from its POST route: no
 * job kind and no hook into clone, index, or sync (AC-9). The service, and
 * with it the in-memory running and failed status, lives as long as this
 * app instance.
 */
export const onboarding: FastifyPluginAsync = async (app) => {
  const { container } = app;
  // Adapters are resolved on use, not at startup, like the other modules.
  const repoIntel = () => container.repoIntel;

  const store = new DrizzleTourStore(container.db, {
    onInvalidRow: (repoId, error) =>
      app.log.warn(
        { repoId, issues: (error as { issues?: { path: unknown }[] }).issues?.map((issue) => issue.path) },
        'stored onboarding tour does not parse; served as no tour',
      ),
  });

  /** Without its own `.git`, Git would read an enclosing work tree (server INSIGHTS 2026-12-06). */
  const hasCheckout = async (repo: TourRepo) => {
    try {
      await access(join(container.git.clonePathFor(repo), '.git'));
      return true;
    } catch {
      return false;
    }
  };

  const service = new OnboardingTourService({
    store,
    index: {
      getIndexState: (repoId) => repoIntel().getIndexState(repoId),
      getRankedFiles: (repoId) => repoIntel().getRankedFiles(repoId),
      // Over-fetches every ranked row so the junk-filtered list is complete (plan decision 3).
      getEligibleRanked: (repoId) => repoIntel().getTopFilesByRank(repoId, MAX_INDEXED_FILES),
      getImportEdges: (repoId) => repoIntel().getImportEdges(repoId),
      getEndpointFiles: (repoId) => repoIntel().getEndpointFiles(repoId),
      getRepoMap: async (repoId) => (await repoIntel().getRepoMap(repoId)).text,
    },
    checkout: createCheckoutReader({
      clonePathFor: (repo) => container.git.clonePathFor(repo),
      listFilesAt: (repo, sha) => container.git.listFilesAt(repo, sha),
      readFilesAt: (repo, sha, paths, opts) => container.git.readFilesAt(repo, sha, paths, opts),
    }),
    hasCheckout,
    // The tokenizer is built on first use, not at startup.
    buildPrompt: (input) => createTourPromptBuilder(container.tokenizer)(input),
    resolveWriter: async (workspaceId) => {
      const { provider, model } = await resolveFeatureModel(container, workspaceId, 'onboarding');
      // Throws `ConfigError` (→ missing_api_key) before any file read when the key is missing.
      const llm = await container.llm(provider);
      return createTourWriter(llm, model);
    },
    classifyError: classifyGenerationError,
    repoIntelEnabled: container.config.repoIntelEnabled,
    log: app.log,
  });

  await app.register(onboardingRoutes, {
    readTour: (scope) => service.readTour(scope),
    startGeneration: (scope) => service.startGeneration(scope),
    workspaceId: async (request) => (await getContext(container, request)).workspaceId,
  });
};
