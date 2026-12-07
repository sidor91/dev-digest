import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { ContextAttachmentPath, ProjectContextFile, ProjectContextList } from '@devdigest/shared';
import { NotFoundError } from '../../../platform/errors.js';
import { IdParams } from '../../_shared/schemas.js';
import type { DocumentList, ListResult, ProjectContextCatalog } from '../application/list-documents.js';

export interface ProjectContextRoutesOptions {
  catalog: Pick<ProjectContextCatalog, 'list' | 'refresh' | 'document'>;
  workspaceId(request: FastifyRequest): Promise<string>;
}

const DocumentQuery = z.object({ path: ContextAttachmentPath });

function serializeList(list: DocumentList): ProjectContextList {
  const settings = { pattern: list.pattern, limit_tokens: list.limitTokens };
  if (list.status === 'not_cloned') return { status: 'not_cloned', ...settings };
  return {
    status: 'ready',
    ...settings,
    scanned_at: list.scannedAt.toISOString(),
    files: list.files,
    tokens_total: list.tokensTotal,
    documents: list.documents.map(({ usedBy, ...doc }) => ({ ...doc, used_by: usedBy })),
  };
}

function listOrNotFound(result: ListResult): ProjectContextList {
  if (result.kind === 'not_found') throw new NotFoundError('Repository not found');
  return serializeList(result.list);
}

/**
 * Project Context page API. Read-only: listing, refresh and preview read the
 * repository's local copy and never write to it (AC-11).
 */
export const projectContextRoutes: FastifyPluginAsync<ProjectContextRoutesOptions> = async (base, options) => {
  const app = base.withTypeProvider<ZodTypeProvider>();
  const { catalog, workspaceId } = options;
  const path = '/repos/:id/context';

  app.get(path, { schema: { params: IdParams, response: { 200: ProjectContextList } } }, async (req) =>
    listOrNotFound(await catalog.list(await workspaceId(req), req.params.id)),
  );

  app.post(`${path}/refresh`, {
    schema: { params: IdParams, response: { 200: ProjectContextList } },
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
  }, async (req) => listOrNotFound(await catalog.refresh(await workspaceId(req), req.params.id)));

  app.get(`${path}/document`, {
    schema: { params: IdParams, querystring: DocumentQuery, response: { 200: ProjectContextFile } },
  }, async (req) => {
    const result = await catalog.document(await workspaceId(req), req.params.id, req.query.path);
    if (result.kind === 'not_found') throw new NotFoundError('Repository not found');
    if (result.kind === 'not_listed') throw new NotFoundError('Document not found');
    return { path: result.path, content: result.content, tokens: result.tokens };
  });
};
