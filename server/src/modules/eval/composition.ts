import type { FastifyPluginAsync } from 'fastify';
import { parseUnifiedDiff } from '../../adapters/git/diff-parser.js';
import { getContext } from '../_shared/context.js';
import { AgentsRepository } from '../agents/repository.js';
import { EvalCaseService } from './application/cases.js';
import { caseRoutes } from './http/case-routes.js';
import { DrizzleEvalCaseStore } from './infrastructure/case-store.js';

/**
 * Wires the eval pipeline module (SPEC-2026-12-13-eval-pipeline). Agents are
 * read through the agents module's repository (spec, Module interactions),
 * and pasted diffs are parsed by the same parser the review runs use.
 */
export const evals: FastifyPluginAsync = async (app) => {
  const { container } = app;
  const { db } = container;
  const agents = new AgentsRepository(db);

  const cases = new EvalCaseService({
    store: new DrizzleEvalCaseStore(db),
    agents: { exists: async (workspaceId, agentId) => (await agents.getById(workspaceId, agentId)) !== undefined },
    parseDiff: parseUnifiedDiff,
  });

  await app.register(caseRoutes, {
    cases,
    workspaceId: async (request) => (await getContext(container, request)).workspaceId,
  });
};
