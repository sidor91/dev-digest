import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { AgentCiOverview, CiCollectResult, CiExportInput, CiPreview, CiPreviewInput, CiRun } from '@devdigest/shared';
import type { CiExport, CiInstallation } from '@devdigest/shared';
import type { RunEvent, RunEventKind } from '@devdigest/shared';
import { AppError, ExternalServiceError, NotFoundError } from '../../../platform/errors.js';
import { IdParams } from '../../_shared/schemas.js';
import type { CiExportRequest, CiExportResult } from '../application/export.js';
import type { CiCollectSummary } from '../application/collect.js';
import type { CiOverviewView } from '../application/overview.js';
import type { CiProgress, CiRunView, InstallationView } from '../application/ports.js';
import type { CiChoices, CiPreviewResult, CiPreviewView, CiScope } from '../application/preview.js';

/** The part of the run bus the install progress uses (the intent operation pattern). */
export interface CiProgressBus {
  begin(channel: string): void;
  publish(channel: string, kind: RunEventKind, msg: string): unknown;
  complete(channel: string): void;
  subscribe(channel: string, listener: (event: RunEvent) => void): () => void;
  onDone(channel: string, listener: () => void): () => void;
  disposeIfIdle(channel: string): void;
}

export interface CiExportRouteOptions {
  preview(scope: CiScope, choices: CiChoices): Promise<CiPreviewResult>;
  exportCi(scope: CiScope, request: CiExportRequest, progress: CiProgress): Promise<CiExportResult>;
  /** Whether the agent exists in the workspace. */
  agentExists(scope: CiScope): Promise<boolean>;
  workspaceId(request: FastifyRequest): Promise<string>;
  bus: CiProgressBus;
}

const NOT_FOUND = { agent: 'Agent not found', repo: 'Repository not found' } as const;
const ZIP_NAME = 'devdigest-ci.zip';
/** The reason the Studio shows on a disabled "Add to CI" (spec AC-2). */
const NOT_ELIGIBLE_MESSAGE = "CI runs only OpenRouter agents. Switch this agent's provider to OpenRouter to export it.";
/** How long a finished progress log stays for a late subscriber. */
const PROGRESS_KEEP_MS = 60_000;
/** Longest wait of a progress stream; an install by pull request takes seconds. */
const PROGRESS_STREAM_MS = 90_000;

const notEligible = () => new AppError('agent_not_eligible', NOT_ELIGIBLE_MESSAGE, 422);

/** Names the file only, never the value (AC-58). */
const generatedSecret = (path: string) =>
  new AppError(
    'generated_secret',
    `The file ${path} would contain a configured secret value (an API key or the GitHub token). Remove it and try again; nothing was exported.`,
    422,
  );

const progressChannel = (scope: CiScope, operationId: string) =>
  `ci-export:${scope.workspaceId}:${scope.agentId}:${operationId}`;

function toWirePreview(view: CiPreviewView): CiPreview {
  return {
    files: view.files,
    runner: {
      path: view.runner.path,
      file_count: view.runner.fileCount,
      total_bytes: view.runner.totalBytes,
      available: view.runner.available,
    },
    check_name: view.checkName,
    replaces: view.replaces && { agent_id: view.replaces.agentId, agent_name: view.replaces.agentName },
  };
}

/** Wire shape of an installation; `outdated` is decided by the caller (AC-54). */
export function toWireInstallation(view: InstallationView, outdated: boolean): CiInstallation {
  return {
    id: view.id,
    agent_id: view.agentId,
    agent_name: view.agentName,
    repo_id: view.repoId,
    repo: view.repoFullName,
    target_type: view.targetType,
    state: view.state,
    config_version: view.configVersion,
    outdated,
    ci_fail_on: view.ciFailOn,
    post_as: view.postAs,
    triggers: view.triggers,
    pr_url: view.prUrl,
    installed_at: view.installedAt,
    last_run: view.lastRun && {
      verdict: view.lastRun.verdict,
      ran_at: view.lastRun.ranAt,
      github_url: view.lastRun.githubUrl,
    },
  };
}

type ExportFailure = Exclude<CiExportResult, { kind: 'zip' } | { kind: 'pull_request' }>;

/** The API error of each refused export (plan section 3, "HTTP routes"). */
function exportError(result: ExportFailure): AppError {
  switch (result.kind) {
    case 'not_found':
      return new NotFoundError(NOT_FOUND[result.entity]);
    case 'not_eligible':
      return notEligible();
    case 'unsupported_target':
      return new AppError('unsupported_target', 'Only GitHub Actions can be exported for now.', 422);
    case 'workflow_rules':
      return new AppError(
        'workflow_rules',
        'The workflow breaks the DevDigest safety rules; fix it and install again.',
        422,
        result.violations,
      );
    case 'bundle_unavailable':
      return new AppError('runner_bundle_unavailable', 'Runner bundle not found', 422);
    case 'replace_not_confirmed':
      return new AppError(
        'replace_not_confirmed',
        `Installing replaces the CI installation of ${result.replaces.agentName} in this repository. Confirm the replacement to continue.`,
        409,
        { agent_id: result.replaces.agentId, agent_name: result.replaces.agentName },
      );
    case 'github_token_missing':
      return new AppError(
        'github_token_missing',
        'Opening a pull request needs a GitHub token. Add one under Settings → API keys, or download the zip.',
        422,
      );
    case 'workflow_scope_required':
      return new AppError(
        'workflow_scope_required',
        'GitHub refused to add the workflow file. The GitHub token needs the `workflow` scope (classic token) ' +
          'or the "Workflows: write" permission (fine-grained token). You can download the files as a zip instead.',
        422,
      );
    case 'generated_secret':
      return generatedSecret(result.path);
    case 'github_error':
      return new ExternalServiceError(result.githubMessage);
  }
}

/**
 * Export to CI routes (plan section 3, "HTTP routes", T6 part). Preview and
 * export answer 404 for an agent or repository outside the workspace. An
 * install by pull request with an `operation_id` publishes its steps on a
 * progress channel that `GET …/export/events/:operationId` replays as SSE
 * (AC-68), ending with the result or the error the POST answers with.
 */
export const ciExportRoutes: FastifyPluginAsync<CiExportRouteOptions> = async (base, options) => {
  const app = base.withTypeProvider<ZodTypeProvider>();
  const { bus } = options;

  app.post(
    '/agents/:id/ci/preview',
    {
      schema: { params: IdParams, body: CiPreviewInput, response: { 200: CiPreview } },
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    },
    async (req) => {
      const scope = { workspaceId: await options.workspaceId(req), agentId: req.params.id };
      const result = await options.preview(scope, {
        repoId: req.body.repo_id,
        triggers: req.body.triggers,
        postAs: req.body.post_as,
      });
      if (result.kind === 'not_found') throw new NotFoundError(NOT_FOUND[result.entity]);
      if (result.kind === 'not_eligible') throw notEligible();
      if (result.kind === 'generated_secret') throw generatedSecret(result.path);
      return toWirePreview(result.preview);
    },
  );

  app.post(
    '/agents/:id/ci/export',
    {
      // No response schema: 200 is either the `CiExport` JSON (`open_pr`) or the zip (`files`).
      schema: { params: IdParams, body: CiExportInput },
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    },
    async (req, reply) => {
      const scope = { workspaceId: await options.workspaceId(req), agentId: req.params.id };
      const body = req.body;
      const channel =
        body.action === 'open_pr' && body.operation_id ? progressChannel(scope, body.operation_id) : null;
      if (channel) bus.begin(channel);
      let result: CiExportResult;
      try {
        result = await options.exportCi(
          scope,
          {
            repoId: body.repo_id,
            target: body.target,
            action: body.action,
            triggers: body.triggers,
            postAs: body.post_as,
            workflow: body.workflow,
            confirmReplace: body.confirm_replace,
          },
          (message) => {
            if (channel) bus.publish(channel, 'info', message);
          },
        );
        if (channel) {
          if (result.kind === 'pull_request') bus.publish(channel, 'result', `Pull request ready: ${result.prUrl}`);
          else if (result.kind !== 'zip') bus.publish(channel, 'error', exportError(result).message);
        }
      } catch (error) {
        if (channel) bus.publish(channel, 'error', 'The installation failed because of an internal error.');
        throw error;
      } finally {
        if (channel) {
          bus.complete(channel);
          setTimeout(() => bus.disposeIfIdle(channel), PROGRESS_KEEP_MS).unref();
        }
      }

      switch (result.kind) {
        case 'zip':
          return reply
            .header('content-type', 'application/zip')
            .header('content-disposition', `attachment; filename="${ZIP_NAME}"`)
            .send(Buffer.from(result.bytes));
        case 'pull_request': {
          // Just generated from the current configuration, so not outdated.
          const exported: CiExport = {
            installation: toWireInstallation(result.installation, false),
            files: result.files,
            pr_url: result.prUrl,
          };
          return exported;
        }
        default:
          throw exportError(result);
      }
    },
  );

  app.get(
    '/agents/:id/ci/export/events/:operationId',
    {
      schema: { params: IdParams.extend({ operationId: z.string().uuid() }) },
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    },
    async (req, reply) => {
      const scope = { workspaceId: await options.workspaceId(req), agentId: req.params.id };
      if (!(await options.agentExists(scope))) throw new NotFoundError(NOT_FOUND.agent);
      const channel = progressChannel(scope, req.params.operationId);
      reply.sse(
        (async function* () {
          const queue: RunEvent[] = [];
          let wake: (() => void) | undefined;
          let done = false;
          const stop = () => {
            done = true;
            wake?.();
          };
          reply.raw.once('close', stop);
          const timeout = setTimeout(stop, PROGRESS_STREAM_MS);
          const unsubscribe = bus.subscribe(channel, (event) => {
            queue.push(event);
            wake?.();
          });
          const offDone = bus.onDone(channel, stop);
          try {
            while (true) {
              const event = queue.shift();
              if (event) {
                yield { id: String(event.seq), event: event.kind, data: JSON.stringify(event) };
                continue;
              }
              if (done) break;
              await new Promise<void>((resolve) => {
                wake = resolve;
              });
              wake = undefined;
            }
          } finally {
            clearTimeout(timeout);
            reply.raw.off('close', stop);
            unsubscribe();
            offDone();
            setTimeout(() => bus.disposeIfIdle(channel), PROGRESS_KEEP_MS).unref();
          }
        })(),
      );
    },
  );
};

export interface CiRunsRouteOptions {
  /** Collect every installation of the workspace (AC-35). */
  collectAll(workspaceId: string): Promise<CiCollectSummary>;
  /** Collect one agent's installations; null when the agent is not in the workspace. */
  collectAgent(scope: CiScope): Promise<CiCollectSummary | null>;
  listRuns(workspaceId: string): Promise<CiRunView[]>;
  /** The agent's CI tab; null when the agent is not in the workspace. */
  overview(scope: CiScope): Promise<CiOverviewView | null>;
  workspaceId(request: FastifyRequest): Promise<string>;
}

/** Wire shape of a collected run. */
export function toWireRun(view: CiRunView): CiRun {
  return {
    id: view.id,
    ci_installation_id: view.installationId,
    repo_id: view.repoId,
    repo: view.repoFullName,
    pr_number: view.prNumber,
    pr_title: view.prTitle,
    pr_url: view.prUrl,
    commit_sha: view.commitSha,
    agent_id: view.agentId,
    agent: view.agentName,
    verdict: view.verdict,
    error_reason: view.errorReason,
    critical: view.critical,
    warning: view.warning,
    suggestion: view.suggestion,
    findings_count: view.findingsCount,
    cost_usd: view.costUsd,
    duration_s: view.durationS,
    github_url: view.githubUrl,
    github_run_id: view.githubRunId,
    ran_at: view.ranAt,
  };
}

/**
 * CI Runs routes (plan section 3, "HTTP routes", T7 part): collection pulls
 * results from GitHub only when asked (AC-35); the lists read stored data.
 */
export const ciRunsRoutes: FastifyPluginAsync<CiRunsRouteOptions> = async (base, options) => {
  const app = base.withTypeProvider<ZodTypeProvider>();

  app.get(
    '/ci/runs',
    { schema: { response: { 200: CiRun.array() } } },
    async (req) => (await options.listRuns(await options.workspaceId(req))).map(toWireRun),
  );

  app.post(
    '/ci/runs/collect',
    {
      schema: { response: { 200: CiCollectResult } },
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    },
    async (req) => options.collectAll(await options.workspaceId(req)),
  );

  app.get(
    '/agents/:id/ci',
    { schema: { params: IdParams, response: { 200: AgentCiOverview } } },
    async (req) => {
      const view = await options.overview({ workspaceId: await options.workspaceId(req), agentId: req.params.id });
      if (!view) throw new NotFoundError(NOT_FOUND.agent);
      return {
        eligible: view.eligible,
        reason: view.reason,
        ci_fail_on: view.ciFailOn,
        installations: view.installations.map(({ installation, outdated }) => toWireInstallation(installation, outdated)),
        runs: view.runs.map(toWireRun),
      };
    },
  );

  app.post(
    '/agents/:id/ci/collect',
    {
      schema: { params: IdParams, response: { 200: CiCollectResult } },
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    },
    async (req) => {
      const summary = await options.collectAgent({ workspaceId: await options.workspaceId(req), agentId: req.params.id });
      if (!summary) throw new NotFoundError(NOT_FOUND.agent);
      return summary;
    },
  );
};
