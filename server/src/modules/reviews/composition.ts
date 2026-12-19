import type { FastifyBaseLogger, FastifyPluginAsync } from 'fastify';
import { OctokitGitHubClient } from '../../adapters/github/octokit.js';
import { shouldWriteVerbosePromptLog } from '../../platform/config.js';
import { createPullImport } from '../pulls/infrastructure/import-pull.js';
import { resolveFeatureModel } from '../settings/feature-models.js';
import { createIntentLaunch, readPullIntent } from './application/intent-launch.js';
import type { RefreshPullDetail } from './application/intent-launch.js';
import { createGenerateIntent } from './application/generate-intent.js';
import type { WriteVerbosePromptLog } from './application/prompt-logging.js';
import { classifyIntent } from './infrastructure/intent-classifier.js';
import { digest } from './infrastructure/intent-fingerprint.js';
import { createIntentSourceReader } from './infrastructure/intent-sources.js';
import { IntentStore } from './infrastructure/intent-store.js';
import { createProjectContextReader } from './infrastructure/project-context-reader.js';
import { createReviewQueue } from './repository/run.repo.js';
import reviewsRoutes from './routes.js';
import { createSmartDiff } from './application/smart-diff.js';
import { smartDiffStore } from './infrastructure/smart-diff-store.js';
import { ReviewService } from './service.js';
import { ReviewRepository } from './repository.js';
import { loadDiff } from './diff-loader.js';
import { getContext } from '../_shared/context.js';
import { createLatestMultiRun, createLaunchMultiRun, createReadMultiRun } from './application/multi-run.js';
import { createMultiRunStore } from './infrastructure/multi-run-store.js';
import { multiRunRoutes } from './http/multi-run-routes.js';

export const reviews: FastifyPluginAsync = async (app) => {
  const { container } = app;
  const store = new IntentStore(container.db);
  const importer = createPullImport(container.db);
  const publicGitHub = new OctokitGitHubClient();
  const repository = new ReviewRepository(container.db);
  const writeVerbosePromptLog: WriteVerbosePromptLog | undefined = container.config.promptAssemblyVerbose ? (entry) => {
    const address = app.server.address();
    if (!address || typeof address === 'string' || !shouldWriteVerbosePromptLog(container.config, address.address, process.stderr.isTTY)) return;
    process.stderr.write(`${JSON.stringify(entry)}\n`);
  } : undefined;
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
  const refreshPullDetail: RefreshPullDetail = async ({ workspaceId, prId, number, repo }) => {
    const github = await container.github();
    const order = await importer.begin();
    await importer.detail(workspaceId, prId, await github.getPullRequest(repo, number), order);
  };
  const generateIntent = createGenerateIntent({
    findPull: async (workspaceId, prId) => {
      const pull = await repository.getPull(workspaceId, prId);
      if (!pull) return { status: 'not_found', entity: 'pull' };
      const repo = await repository.getRepo(pull.repoId);
      if (!repo) return { status: 'not_found', entity: 'repo' };
      return { status: 'ready', number: pull.number, repo: { owner: repo.owner, name: repo.name } };
    },
    begin: (workspaceId, prId) => store.begin(workspaceId, prId),
    capture: async (workspaceId, prId, repo) => {
      const revision = await repository.loadPullRevision(workspaceId, prId);
      if (!revision) return undefined;
      const { diff, baseSha } = await loadDiff(container.git, revision.pull, repo, revision.files, revision.matchingDiff);
      const { title, body, branch, base, headSha, baseSha: pullBaseSha, linkedIssueNumber } = revision.pull;
      return {
        number: revision.pull.number,
        pull: { title, body, branch, base, headSha, baseSha: pullBaseSha, linkedIssueNumber },
        diff, diffBaseSha: baseSha, commits: revision.commits,
      };
    },
    refresh: refreshPullDetail,
    prepare: launch.prepare,
  });
  const service = new ReviewService(container, repository, createReviewQueue(container.db), launch, refreshPullDetail, {
    createReader: () => createProjectContextReader(container.git, container.tokenizer),
    limitTokens: container.config.projectContextMaxTokens,
  }, writeVerbosePromptLog);
  await app.register(reviewsRoutes, {
    service,
    readIntent: async (workspaceId: string, prId: string) => readPullIntent(await store.find(workspaceId, prId)),
    generateIntent,
    readSmartDiff: createSmartDiff(smartDiffStore(container.db)),
    writeVerbosePromptLog,
  });

  const multiRuns = createMultiRunStore(container.db);
  await app.register(multiRunRoutes, {
    workspaceId: async (req) => (await getContext(container, req)).workspaceId,
    launch: createLaunchMultiRun({
      findAgents: multiRuns.findAgents,
      pullExists: multiRuns.pullExists,
      start: (workspaceId, prId, agents, log: FastifyBaseLogger) => service.startMultiRun(workspaceId, prId, agents, log),
    }),
    read: createReadMultiRun({ load: multiRuns.load }),
    latest: createLatestMultiRun({ pullExists: multiRuns.pullExists, latestId: multiRuns.latestId }),
  });
};
