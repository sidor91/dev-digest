import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { AgentSkillLink } from '@devdigest/shared';
import { IdParams } from '../../_shared/schemas.js';
import { NotFoundError, ValidationError } from '../../../platform/errors.js';
import { MAX_SKILL_ORDER, type AgentSkillStore, type SkillLinkResult } from '../application/skill-links.js';

const uniqueIds = (ids: string[]) => new Set(ids).size === ids.length;
const skillId = z.string().uuid().transform((id) => id.toLowerCase());

const SetSkillsBody = z.union([
  z.object({
    links: z.array(z.object({ skill_id: skillId, enabled: z.boolean() }))
      .refine((links) => uniqueIds(links.map((link) => link.skill_id)), 'Duplicate skills'),
  }).strict(),
  z.object({
    skill_ids: z.array(skillId).refine(uniqueIds, 'Duplicate skills'),
  }).strict(),
  z.object({
    skill_id: skillId,
    order: z.number().int().min(-MAX_SKILL_ORDER - 1).max(MAX_SKILL_ORDER).optional(),
    enabled: z.boolean().optional(),
  }).strict(),
]);

function response(result: SkillLinkResult): AgentSkillLink[] {
  if (result.kind === 'agent-not-found') throw new NotFoundError('Agent not found');
  if (result.kind === 'unknown-skill') throw new ValidationError('A selected skill is unavailable');
  return result.links.map(({ agentId, skillId, order, enabled }) => ({
    agent_id: agentId,
    skill_id: skillId,
    order,
    enabled,
  }));
}

export function skillLinkRoutes(
  store: AgentSkillStore,
  workspaceIdFor: (req: FastifyRequest) => Promise<string>,
): FastifyPluginAsync {
  return async (instance) => {
    const app = instance.withTypeProvider<ZodTypeProvider>();
    const schema = { params: IdParams, response: { 200: z.array(AgentSkillLink) } };
    app.get('/agents/:id/skills', { schema }, async (req) =>
      response(await store.list(await workspaceIdFor(req), req.params.id)),
    );
    app.post('/agents/:id/skills', { schema: { ...schema, body: SetSkillsBody } }, async (req) => {
      const workspaceId = await workspaceIdFor(req);
      const { id } = req.params;
      const body = req.body;
      if ('links' in body) {
        return response(await store.update(workspaceId, id, {
          kind: 'replace',
          skills: body.links.map(({ skill_id, enabled }) => ({ skillId: skill_id, enabled })),
        }));
      }
      if ('skill_ids' in body) {
        return response(await store.update(workspaceId, id, {
          kind: 'replace',
          skills: body.skill_ids.map((skillId) => ({ skillId })),
        }));
      }
      return response(await store.update(workspaceId, id, {
        kind: 'link', skillId: body.skill_id, order: body.order, enabled: body.enabled,
      }));
    });
  };
}
