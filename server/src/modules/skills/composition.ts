import type { FastifyPluginAsync } from 'fastify';
import { getContext } from '../_shared/context.js';
import { skillRoutes } from './http/routes.js';
import { SkillsRepository } from './infrastructure/skills-repository.js';

export const skills: FastifyPluginAsync = async (app) => {
  await app.register(skillRoutes, {
    store: new SkillsRepository(app.container.db),
    workspaceId: async (request) => (await getContext(app.container, request)).workspaceId,
  });
};
