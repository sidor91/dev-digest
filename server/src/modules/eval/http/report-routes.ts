import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  EvalAgentDashboard,
  EvalComparison,
  EvalDashboardOverview,
  EvalRun,
  type EvalTrendPoint,
} from '@devdigest/shared';
import { AppError, NotFoundError } from '../../../platform/errors.js';
import { IdParams } from '../../_shared/schemas.js';
import type { EvalReportService, FlaggedRun } from '../application/reports.js';
import { toEvalRun } from './run-routes.js';

interface Options {
  reports: EvalReportService;
  workspaceId(request: FastifyRequest): Promise<string>;
}

/** `?days=7|30|90`, 30 when absent (AC-61); any other value answers 422. */
const PeriodQuery = z.object({
  days: z.enum(['7', '30', '90']).default('30').transform(Number),
});

/** `?base=&head=`: two run ids, in any order (AC-49). */
const CompareQuery = z.object({ base: z.string().uuid(), head: z.string().uuid() });

const AGENT_NOT_FOUND = 'Agent not found';

/** AC-64, AC-65: one chart point per finished run. */
function toTrendPoint(run: FlaggedRun): EvalTrendPoint {
  return {
    run_id: run.id,
    started_at: run.started_at.toISOString(),
    recall: run.metrics.recall,
    precision: run.metrics.precision,
    grounding_pass_rate: run.metrics.grounding_pass_rate,
    dataset_version: run.dataset,
    scoring_rule_version: run.scoring_rule_version,
    model: run.config.model,
    agent_version: run.config.agent_version,
    skills_changed_since_same_version: run.skills_changed_since_same_version,
    cost_usd: run.cost_usd,
    trials: run.trials,
  };
}

/**
 * Eval read routes (EP API): run history, comparison and dashboards. Read
 * only, so no rate limit. An agent or run of another workspace answers 404,
 * also when only one of the two compared runs is foreign.
 */
export const reportRoutes: FastifyPluginAsync<Options> = async (base, options) => {
  const app = base.withTypeProvider<ZodTypeProvider>();
  const { reports, workspaceId } = options;

  // AC-46, AC-47: the agent's runs of the period, newest first.
  app.get(
    '/agents/:id/eval-runs',
    { schema: { params: IdParams, querystring: PeriodQuery, response: { 200: z.array(EvalRun) } } },
    async (req) => {
      const runs = await reports.history(await workspaceId(req), req.params.id, req.query.days);
      if (!runs) throw new NotFoundError(AGENT_NOT_FOUND);
      return runs.map(toEvalRun);
    },
  );

  // AC-49..AC-52, AC-54, AC-56: the older run is the base whatever the query order.
  app.get(
    '/eval-runs/compare',
    { schema: { querystring: CompareQuery, response: { 200: EvalComparison } } },
    async (req) => {
      const result = await reports.compare(await workspaceId(req), req.query.base, req.query.head);
      switch (result.kind) {
        case 'not_found':
          throw new NotFoundError('Eval run not found');
        case 'different_agents':
          throw new AppError('different_agents', 'Only runs of the same agent can be compared', 422);
        case 'compared': {
          const { comparison } = result;
          return { ...comparison, base: toEvalRun(comparison.base), head: toEvalRun(comparison.head) };
        }
      }
    },
  );

  // AC-59: every agent with a case or a run, and the recent runs of all agents.
  app.get(
    '/eval-dashboard',
    { schema: { querystring: PeriodQuery, response: { 200: EvalDashboardOverview } } },
    async (req) => {
      const overview = await reports.overview(await workspaceId(req), req.query.days);
      return {
        period_days: overview.period_days,
        agents: overview.agents.map((agent) => ({
          agent_id: agent.id,
          name: agent.name,
          model: agent.model,
          enabled: agent.enabled,
          latest: agent.latest && toEvalRun(agent.latest),
          recall_trend: agent.recall_trend,
        })),
        recent_runs: overview.recent_runs.map(toEvalRun),
      };
    },
  );

  // AC-61..AC-67: one agent's latest results, banner, trend and runs.
  app.get(
    '/agents/:id/eval-dashboard',
    { schema: { params: IdParams, querystring: PeriodQuery, response: { 200: EvalAgentDashboard } } },
    async (req) => {
      const dashboard = await reports.agentDashboard(await workspaceId(req), req.params.id, req.query.days);
      if (!dashboard) throw new NotFoundError(AGENT_NOT_FOUND);
      return {
        agent_id: dashboard.agent_id,
        period_days: dashboard.period_days,
        latest: dashboard.latest && toEvalRun(dashboard.latest),
        previous_comparable: dashboard.previous_comparable && toEvalRun(dashboard.previous_comparable),
        alert: dashboard.alert,
        trend: dashboard.trend.map(toTrendPoint),
        runs: dashboard.runs.map(toEvalRun),
      };
    },
  );
};
