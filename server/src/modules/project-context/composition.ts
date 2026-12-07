import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { getContext } from '../_shared/context.js';
import { ContextAttachmentService } from './application/attachments.js';
import { ProjectContextCatalog } from './application/list-documents.js';
import { attachmentRoutes } from './http/attachment-routes.js';
import { projectContextRoutes } from './http/routes.js';
import { createAttachmentStore } from './infrastructure/attachments-store.js';
import { GitScan } from './infrastructure/git-scan.js';
import { findRepo } from './infrastructure/repo-lookup.js';
import { UsedByStore } from './infrastructure/used-by-store.js';

/**
 * Project context module: discovery of repository Markdown documents for the
 * Project Context page, and the agent and skill attachments that name them.
 * Routes receive the use cases, never the database.
 */
export const projectContext: FastifyPluginAsync = async (app) => {
  const { container } = app;
  const usedBy = new UsedByStore(container.db);
  const catalog = new ProjectContextCatalog(
    {
      findRepo: (workspaceId, repoId) => findRepo(container.db, workspaceId, repoId),
      scan: new GitScan(container.git),
      countTokens: (text) => container.tokenizer.count(text),
      usedBy: (workspaceId, repoId) => usedBy.usedBy(workspaceId, repoId),
    },
    {
      patterns: container.config.projectContextPatterns,
      limitTokens: container.config.projectContextMaxTokens,
    },
  );
  const workspaceId = async (request: FastifyRequest) => (await getContext(container, request)).workspaceId;

  // Validation rescans through the page's catalog, so a save also refreshes its cache.
  const attachments = new ContextAttachmentService({
    store: createAttachmentStore(container.db),
    listPaths: async (workspace, repoId) => {
      const result = await catalog.refresh(workspace, repoId);
      if (result.kind === 'not_found') return undefined;
      return new Set(result.list.status === 'ready' ? result.list.documents.map((doc) => doc.path) : []);
    },
  });

  await app.register(projectContextRoutes, { catalog, workspaceId });
  await app.register(attachmentRoutes, { attachments, workspaceId });
};
