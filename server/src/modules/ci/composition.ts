import type { FastifyPluginAsync } from 'fastify';
import { getContext } from '../_shared/context.js';
import type { CiCollectionLogEntry, CiFileCodec, CiSecrets, RunnerBundleSource } from './application/ports.js';
import { exportCi } from './application/export.js';
import { previewCiExport } from './application/preview.js';
import { collectAgentCiRuns, collectCiRuns } from './application/collect.js';
import { agentCiOverview } from './application/overview.js';
import { ciExportRoutes, ciRunsRoutes } from './http/routes.js';
import { ciArtifactReader, createGitHubActionsPort } from './infrastructure/github-runs.js';
import { DrizzleCiAgentSource } from './infrastructure/agent-source.js';
import { DrizzleCiStore } from './infrastructure/ci-store.js';
import { createGitHubPullRequestPort } from './infrastructure/github-publish.js';
import { assertNoKnownSecret, GeneratedSecretError, generateCiFiles } from './infrastructure/ci-files.js';
import { readRunnerBundle } from './infrastructure/runner-bundle.js';
import { checkWorkflowText } from './infrastructure/yaml-codec.js';
import { zipFiles } from './infrastructure/zip.js';
import { WORKFLOW_PATH } from './domain/constants.js';
import type { SecretKey } from '@devdigest/shared';
import { SECRET_KEY_BY_PROVIDER } from '../settings/constants.js';

/** File generation, workflow rules and zip from the CI infrastructure, behind the use-case port. */
const codec: CiFileCodec = {
  generate: ({ agent, skills, triggers, postAs }) => {
    const generated = generateCiFiles({ agent, skills, triggers, postAs, secretValues: [] });
    return { files: generated.files, workflowPath: WORKFLOW_PATH, digest: generated.digest };
  },
  checkWorkflow: checkWorkflowText,
  fileWithKnownSecret: (files, secretValues) => {
    try {
      assertNoKnownSecret(files, secretValues);
      return null;
    } catch (error) {
      if (error instanceof GeneratedSecretError) return error.path;
      throw error;
    }
  },
  zip: zipFiles,
};

/**
 * Secret keys whose configured values must never reach a generated file or a
 * message (AC-58): every key a connection can persist, so a provider added to
 * the settings map is covered without editing this list.
 */
export function ciSecretKeys(byProvider: Record<string, SecretKey> = SECRET_KEY_BY_PROVIDER): SecretKey[] {
  return [...new Set(Object.values(byProvider))];
}

/**
 * Wires Export to CI (spec docs/specs/2026-12-17-export-to-ci). The runner
 * bundle is read from `CI_RUNNER_BUNDLE_DIR` on each request, so a bundle
 * built after startup is picked up (AC-19).
 */
export const ci: FastifyPluginAsync = async (app) => {
  const { container } = app;
  const source = new DrizzleCiAgentSource(container.db);
  const store = new DrizzleCiStore(container.db);
  const bundle: RunnerBundleSource = { read: () => readRunnerBundle(container.config.ciRunnerBundleDir) };

  const secrets: CiSecrets = {
    values: async () => {
      const values = await Promise.all(ciSecretKeys().map((key) => container.secrets.get(key)));
      return values.filter((value): value is string => typeof value === 'string' && value.trim() !== '');
    },
    hasGithubToken: async () => Boolean((await container.secrets.get(SECRET_KEY_BY_PROVIDER.github))?.trim()),
  };
  const pullRequests = createGitHubPullRequestPort(() => container.github());
  const deps = { source, store, codec, bundle, pullRequests, secrets };

  await app.register(ciExportRoutes, {
    preview: (scope, choices) => previewCiExport(deps, scope, choices),
    exportCi: (scope, request, progress) => exportCi(deps, scope, request, progress),
    agentExists: async ({ workspaceId, agentId }) => (await source.agent(workspaceId, agentId)) !== undefined,
    bus: container.runBus,
    workspaceId: async (request) => (await getContext(container, request)).workspaceId,
  });

  const collectDeps = {
    store,
    actions: createGitHubActionsPort(() => container.github()),
    artifacts: ciArtifactReader,
    log: (entry: CiCollectionLogEntry) => app.log.info(entry, 'ci collection'),
    secrets,
  };
  await app.register(ciRunsRoutes, {
    collectAll: (workspaceId) => collectCiRuns(collectDeps, workspaceId),
    collectAgent: ({ workspaceId, agentId }) => collectAgentCiRuns({ ...collectDeps, source }, workspaceId, agentId),
    listRuns: (workspaceId) => store.listRuns(workspaceId),
    overview: ({ workspaceId, agentId }) => agentCiOverview({ source, store, codec }, workspaceId, agentId),
    workspaceId: async (request) => (await getContext(container, request)).workspaceId,
  });
};
