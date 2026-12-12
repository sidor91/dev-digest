import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { AgentContextAttachments, ContextAttachments } from '@devdigest/shared';
import { AppError, NotFoundError, ValidationError } from '../../../platform/errors.js';
import { IdParams } from '../../_shared/schemas.js';
import type {
  AttachmentProblem,
  ContextAttachmentService,
  InheritedAttachment,
  StoredAttachment,
} from '../application/attachments.js';

export interface AttachmentRoutesOptions {
  attachments: Pick<ContextAttachmentService, 'agent' | 'skill' | 'replaceAgent' | 'replaceSkill'>;
  workspaceId(request: FastifyRequest): Promise<string>;
}

const PROBLEM_TEXT: Record<AttachmentProblem['reason'], string> = {
  duplicate: 'is attached twice',
  unknown_repo: 'names a repository that is not in the workspace',
  unknown_path: 'is not a project context document of its repository',
};

function rejected(problems: AttachmentProblem[]): never {
  const [first] = problems;
  const more = problems.length > 1 ? ` (and ${problems.length - 1} more)` : '';
  throw new ValidationError(`Attachment ${first!.path} ${PROBLEM_TEXT[first!.reason]}${more}`, {
    problems: problems.map(({ index, repoId, path, reason }) => ({ index, repo_id: repoId, path, reason })),
  });
}

/** The stored list changed during the save; the client can send the same draft again. */
function conflict(): never {
  throw new AppError('conflict', 'The attachments changed while saving. Try saving again.', 409);
}

const toWire = (attachments: StoredAttachment[]) =>
  attachments.map(({ repoId, path }) => ({ repo_id: repoId, path }));
const inheritedToWire = (inherited: InheritedAttachment[]) =>
  inherited.map(({ repoId, path, skillId, skillName }) => ({
    repo_id: repoId, path, skill_id: skillId, skill_name: skillName,
  }));
const fromWire = (body: ContextAttachments) =>
  body.attachments.map(({ repo_id, path }) => ({ repoId: repo_id, path }));

/**
 * Attachment read and replace API for agents and skills. A PUT replaces the
 * whole ordered list across all repositories (the editor's draft on Save).
 */
export const attachmentRoutes: FastifyPluginAsync<AttachmentRoutesOptions> = async (base, options) => {
  const app = base.withTypeProvider<ZodTypeProvider>();
  const { attachments, workspaceId } = options;
  const agentSchema = { params: IdParams, response: { 200: AgentContextAttachments } };
  const skillSchema = { params: IdParams, response: { 200: ContextAttachments } };
  // A save rescans the repositories of newly attached documents.
  const saveLimit = { rateLimit: { max: 30, timeWindow: '1 minute' } };

  app.get('/agents/:id/context', { schema: agentSchema }, async (req) => {
    const result = await attachments.agent(await workspaceId(req), req.params.id);
    if (result.kind === 'not_found') throw new NotFoundError('Agent not found');
    return { attachments: toWire(result.attachments), inherited: inheritedToWire(result.inherited) };
  });

  app.put('/agents/:id/context', { schema: { ...agentSchema, body: ContextAttachments }, config: saveLimit }, async (req) => {
    const result = await attachments.replaceAgent(await workspaceId(req), req.params.id, fromWire(req.body));
    if (result.kind === 'not_found') throw new NotFoundError('Agent not found');
    if (result.kind === 'rejected') rejected(result.problems);
    if (result.kind === 'conflict') conflict();
    return { attachments: toWire(result.attachments), inherited: inheritedToWire(result.inherited) };
  });

  app.get('/skills/:id/context', { schema: skillSchema }, async (req) => {
    const result = await attachments.skill(await workspaceId(req), req.params.id);
    if (result.kind === 'not_found') throw new NotFoundError('Skill not found');
    return { attachments: toWire(result.attachments) };
  });

  app.put('/skills/:id/context', { schema: { ...skillSchema, body: ContextAttachments }, config: saveLimit }, async (req) => {
    const result = await attachments.replaceSkill(await workspaceId(req), req.params.id, fromWire(req.body));
    if (result.kind === 'not_found') throw new NotFoundError('Skill not found');
    if (result.kind === 'rejected') rejected(result.problems);
    if (result.kind === 'conflict') conflict();
    return { attachments: toWire(result.attachments) };
  });
};
