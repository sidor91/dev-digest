import type { FastifyPluginAsync } from 'fastify';
import { getContext } from '../_shared/context.js';
import { skillLinkRoutes } from './http/skill-link-routes.js';
import { createAgentSkillStore } from './infrastructure/skill-link-store.js';
import agentsRoutes from './routes.js';

const agents: FastifyPluginAsync = async (app) => {
  await app.register(agentsRoutes);
  const store = createAgentSkillStore(app.container.db);
  await app.register(skillLinkRoutes(store, async (req) => {
    const { workspaceId } = await getContext(app.container, req);
    return workspaceId;
  }));
};

export default agents;
