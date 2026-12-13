import { estimateRun, meanCaseTrialCost, type CostSample, type RunEstimate } from '../domain/estimate.js';
import type { StoredRun } from './ports.js';
import type { StartRunResult } from './runs.js';

/** An agent of the workspace as a run confirmation and "Run all agents" see it. */
export interface PlannedAgent {
  id: string;
  name: string;
  enabled: boolean;
  case_count: number;
  /** True while the agent has a queued or running run. */
  active: boolean;
  /**
   * The case-trials of the agent's latest succeeded run whose cost is known,
   * or null when it has no such run (AC-22).
   */
  basis: CostSample[] | null;
}

/** Workspace-scoped reads for estimates and "Run all agents". */
export interface RunPlanReader {
  /** Undefined when the agent is not in the workspace. */
  agent(workspaceId: string, agentId: string): Promise<PlannedAgent | undefined>;
  /** Every agent of the workspace, in a stable order. */
  agents(workspaceId: string): Promise<PlannedAgent[]>;
}

/** The run start of `EvalRunService` (AC-23, AC-28, AC-29). */
export interface RunStarter {
  start(workspaceId: string, agentId: string, trials: number): Promise<StartRunResult>;
}

export type SkipReason = 'disabled' | 'no_cases' | 'run_active';

export interface RunAllResult {
  started: StoredRun[];
  skipped: { agent_id: string; agent_name: string; reason: SkipReason }[];
}

export interface EvalRunPlanDeps {
  reader: RunPlanReader;
  runs: RunStarter;
}

function basisOf(agent: PlannedAgent) {
  return { cases: agent.case_count, mean_cost_usd: agent.basis === null ? null : meanCaseTrialCost(agent.basis) };
}

/** The agents "Run all agents" would start (AC-60). */
function wouldRun(agent: PlannedAgent): boolean {
  return agent.enabled && !agent.active && agent.case_count > 0;
}

/**
 * Run confirmations and "Run all agents" (AC-22, AC-60). An estimate counts
 * the reviews a run makes and prices them from the agent's latest finished
 * run with a known cost. "Run all agents" starts each enabled agent through
 * the ordinary run start, so each run is checked, frozen and executed as a
 * single run is, and runs of different agents execute in parallel (AC-30).
 */
export class EvalRunPlanService {
  constructor(private readonly deps: EvalRunPlanDeps) {}

  /** Undefined when the agent is not in the workspace. */
  async estimate(workspaceId: string, agentId: string, trials: number): Promise<RunEstimate | undefined> {
    const agent = await this.deps.reader.agent(workspaceId, agentId);
    return agent ? estimateRun([basisOf(agent)], trials) : undefined;
  }

  /** The estimate over the agents "Run all agents" would start; partial when some have no estimate. */
  async estimateAll(workspaceId: string, trials: number): Promise<RunEstimate> {
    const agents = await this.deps.reader.agents(workspaceId);
    return estimateRun(agents.filter(wouldRun).map(basisOf), trials);
  }

  /**
   * AC-60: one run per enabled agent; the run start itself decides "no
   * cases" and "already running", so a case or run added since the listing
   * is respected. An agent deleted since the listing is left out.
   */
  async runAll(workspaceId: string, trials: number): Promise<RunAllResult> {
    const result: RunAllResult = { started: [], skipped: [] };
    for (const agent of await this.deps.reader.agents(workspaceId)) {
      const skip = (reason: SkipReason) =>
        result.skipped.push({ agent_id: agent.id, agent_name: agent.name, reason });
      if (!agent.enabled) {
        skip('disabled');
        continue;
      }
      const started = await this.deps.runs.start(workspaceId, agent.id, trials);
      if (started.kind === 'started') result.started.push(started.run);
      else if (started.kind !== 'not_found') skip(started.kind);
    }
    return result;
  }
}
