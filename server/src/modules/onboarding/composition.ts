import type { FastifyPluginAsync } from 'fastify';
import { getContext } from '../_shared/context.js';
import { MAX_INDEXED_FILES } from '../repo-intel/constants.js';
import { resolveFeatureModel } from '../settings/feature-models.js';
import { OnboardingTourService } from './application/onboarding-tour.js';
import { onboardingRoutes } from './http/routes.js';
import { createCheckoutReader, hasCheckout } from './infrastructure/checkout-reader.js';
import { createTourPromptBuilder } from './infrastructure/prompt.js';
import { DrizzleTourStore } from './infrastructure/tour-store.js';
import { classifyGenerationError, createTourWriter } from './infrastructure/tour-writer.js';

/** How long closing the app waits for a generation in flight. */
const CLOSE_WAIT_MS = 5000;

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
    hasCheckout: (repo) => hasCheckout(container.git, repo),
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

  // A generation in flight finishes before the app's database pool closes,
  // within a short bound so shutdown never hangs on a model call. `preClose`,
  // not `onClose`: onClose hooks run last-registered-first, and `buildApp`
  // registers its pool-close hook after the modules, so an onClose wait here
  // would run after the pool is gone. Fastify runs every preClose hook,
  // including this encapsulated one, before any onClose hook. The bound stays
  // under Fastify's 10 s plugin timeout.
  app.addHook('preClose', async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bound = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, CLOSE_WAIT_MS);
    });
    try {
      await Promise.race([service.idle(), bound]);
    } finally {
      clearTimeout(timer);
    }
  });

  await app.register(onboardingRoutes, {
    readTour: (scope) => service.readTour(scope),
    startGeneration: (scope) => service.startGeneration(scope),
    workspaceId: async (request) => (await getContext(container, request)).workspaceId,
  });
};
