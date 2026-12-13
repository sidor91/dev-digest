import type { FastifyPluginAsync } from 'fastify';
import { parseUnifiedDiff } from '../../adapters/git/diff-parser.js';
import { getContext } from '../_shared/context.js';
import { AgentsRepository } from '../agents/repository.js';
import { EvalCaseService } from './application/cases.js';
import { EvalCaseDraftService } from './application/draft.js';
import type { EvalAgentReader } from './application/ports.js';
import { caseRoutes } from './http/case-routes.js';
import { DrizzleEvalCaseStore } from './infrastructure/case-store.js';
import { DrizzleFindingSource } from './infrastructure/finding-source.js';

/**
 * Wires the eval pipeline module (SPEC-2026-12-13-eval-pipeline). Agents are
 * read through the agents module's repository, and findings, pull requests
 * and their diffs through the reviews module's data (spec, Module
 * interactions). Pasted diffs are parsed by the same parser the review runs use.
 */
export const evals: FastifyPluginAsync = async (app) => {
  const { container } = app;
  const { db } = container;
  const agents = new AgentsRepository(db);

  const agentReader: EvalAgentReader = {
    exists: async (workspaceId, agentId) => (await agents.getById(workspaceId, agentId)) !== undefined,
  };
  const store = new DrizzleEvalCaseStore(db);
  // Findings, pull requests and diffs are read through the reviews module's data (spec, Module interactions).
  const findings = new DrizzleFindingSource(db, () => container.git);

  const cases = new EvalCaseService({ store, agents: agentReader, findings, parseDiff: parseUnifiedDiff });
  const drafts = new EvalCaseDraftService({ findings, agents: agentReader, store, parseDiff: parseUnifiedDiff });

  await app.register(caseRoutes, {
    cases,
    drafts,
    workspaceId: async (request) => (await getContext(container, request)).workspaceId,
  });
};
