import type { FastifyPluginAsync } from 'fastify';
import { getContext } from '../_shared/context.js';
import { createBlastRadiusReader } from '../blast/composition.js';
import { UsedByStore } from '../project-context/infrastructure/used-by-store.js';
import { readPullIntent } from '../reviews/application/intent-launch.js';
import { IntentStore } from '../reviews/infrastructure/intent-store.js';
import { classifyFile } from '../reviews/domain/smart-diff/index.js';
import { latestReviewFindings } from '../reviews/infrastructure/latest-review.js';
import { createProjectContextReader } from '../reviews/infrastructure/project-context-reader.js';
import { loadPullRevision } from '../reviews/repository/pull.repo.js';
import { resolveFeatureModel } from '../settings/feature-models.js';
import type { BriefFactReader } from './application/ports.js';
import { PrBriefService } from './application/pr-brief.js';
import { CLOSE_WAIT_MS } from './domain/limits.js';
import { briefRoutes } from './http/routes.js';
import { DrizzleBriefStore } from './infrastructure/brief-store.js';
import { classifyBriefError, createBriefWriter } from './infrastructure/brief-writer.js';
import { readBriefDocuments } from './infrastructure/documents.js';
import { intentFact } from './infrastructure/intent-fact.js';
import { createLinkedIssueReader } from './infrastructure/issue-reader.js';
import { createBriefPromptBuilder } from './infrastructure/prompt.js';
import { createPullFactReader } from './infrastructure/pull-facts.js';

/**
 * Wires the PR Brief. A generation starts only from its POST route (AC-15):
 * no job kind and no hook into sync, review, or the seed. The service, and
 * with it the in-memory generating state, lives as long as this app instance.
 *
 * The brief reads other modules' data through their own readers (spec,
 * Module interactions): Intent through the reviews module's store and
 * `readPullIntent`, the blast radius through the blast module's reader, the
 * latest review's findings and the project documents through the reviews
 * module, and document attachments through the project context module.
 */
export const brief: FastifyPluginAsync = async (app) => {
  const { container } = app;
  const { db } = container;

  const store = new DrizzleBriefStore(db, {
    onInvalidRow: (prId, error) =>
      app.log.warn(
        { prId, issues: (error as { issues?: { path: unknown }[] }).issues?.map((issue) => issue.path) },
        'stored pr brief does not parse; served as no brief',
      ),
  });
  const intents = new IntentStore(db);
  const usedBy = new UsedByStore(db);
  // Adapters are resolved on use, not at startup, like the other modules.
  const readBlast = createBlastRadiusReader(container);

  const facts: BriefFactReader = {
    pull: createPullFactReader({
      loadRevision: (workspaceId, prId) => loadPullRevision(db, workspaceId, prId),
      classifyFile,
    }),
    intent: async ({ workspaceId, pull }) => intentFact(readPullIntent(await intents.find(workspaceId, pull.id))),
    blast: async ({ workspaceId, pull }) => (await readBlast(workspaceId, pull.id))?.radius,
    linkedIssue: createLinkedIssueReader(() => container.github()),
    latestFindings: ({ workspaceId, pull }) => latestReviewFindings(db, workspaceId, pull.id),
    documents: (scope) =>
      readBriefDocuments(
        {
          usedBy: (workspaceId, repoId) => usedBy.usedBy(workspaceId, repoId),
          // One reader per generation: it shares one head lookup and one fetch per pull request.
          read: createProjectContextReader(container.git, container.tokenizer),
        },
        scope,
      ),
  };

  const service = new PrBriefService({
    store,
    facts,
    // The tokenizer is built on first use, not at startup.
    buildPrompt: (input) => createBriefPromptBuilder(container.tokenizer)(input),
    resolveWriter: async (workspaceId) => {
      const { provider, model } = await resolveFeatureModel(container, workspaceId, 'risk_brief');
      // Throws `ConfigError` (→ missing_api_key) before any fact read when the key is missing (AC-20).
      const llm = await container.llm(provider);
      return createBriefWriter(llm, model);
    },
    classifyError: classifyBriefError,
    log: app.log,
  });

  // A generation in flight, or an abandoned call it waits for, finishes
  // before the app's database pool closes, within a short bound so shutdown
  // never hangs on a model call. `preClose`, not `onClose`: `buildApp`
  // registers its pool-close `onClose` hook after the modules, and onClose
  // hooks run last-registered-first (server INSIGHTS 2026-12-08). The bound
  // stays under Fastify's 10 s plugin timeout.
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

  await app.register(briefRoutes, {
    readBrief: (scope) => service.readBrief(scope),
    generate: (scope) => service.generate(scope),
    workspaceId: async (request) => (await getContext(container, request)).workspaceId,
  });
};
