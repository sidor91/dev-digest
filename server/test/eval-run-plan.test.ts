import { describe, expect, it } from 'vitest';
import type { StoredRun } from '../src/modules/eval/application/ports.js';
import {
  EvalRunPlanService,
  type PlannedAgent,
  type RunPlanReader,
} from '../src/modules/eval/application/run-plan.js';
import type { StartRunResult } from '../src/modules/eval/application/runs.js';
import { STARTED_AT, WORKSPACE, liveConfig } from './helpers/eval-runs.js';

/**
 * AC-22 and AC-60 (SPEC-2026-12-13-eval-pipeline): the estimate of one
 * agent's run and of "Run all agents", and "Run all agents" itself, which
 * starts one run per enabled agent with cases and no active run and reports
 * the skipped agents. Stub reader and starter; no database, no model.
 */

function agent(overrides: Partial<PlannedAgent> & { id: string }): PlannedAgent {
  return {
    name: `Agent ${overrides.id}`,
    enabled: true,
    case_count: 2,
    active: false,
    basis: [{ status: 'scored', cost_usd: 0.001 }],
    ...overrides,
  };
}

function storedRun(agentId: string, trials: number): StoredRun {
  return {
    id: `run-of-${agentId}`,
    agent_id: agentId,
    agent_name: `Agent ${agentId}`,
    status: 'queued',
    failure_reason: null,
    trials,
    dataset: { number: 1, fingerprint: 'f' },
    case_count: 2,
    scoring_rule_version: 'file-line-overlap/1',
    config: liveConfig(),
    metrics: {
      recall: null,
      precision: null,
      grounding_pass_rate: null,
      invalid_citations: 0,
      case_trials_passed: 0,
      case_trials_scored: 0,
      case_trials_errored: 0,
    },
    progress: { done: 0, total: 2 * trials },
    cost_usd: null,
    cost_partial: false,
    started_at: STARTED_AT,
    finished_at: null,
    duration_ms: null,
  };
}

class StubReader implements RunPlanReader {
  constructor(readonly list: PlannedAgent[]) {}
  async agent(workspaceId: string, agentId: string) {
    return workspaceId === WORKSPACE ? this.list.find((item) => item.id === agentId) : undefined;
  }
  async agents(workspaceId: string) {
    return workspaceId === WORKSPACE ? this.list : [];
  }
}

/** Answers each start with the scripted result, `started` by default. */
class StubStarter {
  readonly calls: { workspaceId: string; agentId: string; trials: number }[] = [];
  constructor(private readonly answers: Record<string, StartRunResult['kind']> = {}) {}
  async start(workspaceId: string, agentId: string, trials: number): Promise<StartRunResult> {
    this.calls.push({ workspaceId, agentId, trials });
    const kind = this.answers[agentId] ?? 'started';
    return kind === 'started' ? { kind, run: storedRun(agentId, trials) } : { kind };
  }
}

function service(list: PlannedAgent[], starter = new StubStarter()) {
  return { starter, plan: new EvalRunPlanService({ reader: new StubReader(list), runs: starter }) };
}

describe('estimate of one agent run (AC-22)', () => {
  it('multiplies the agent cases by the trials and by the mean cost of its latest finished run', async () => {
    const { plan } = service([
      agent({ id: 'a', case_count: 4, basis: [{ status: 'scored', cost_usd: 0.002 }, { status: 'scored', cost_usd: 0.004 }] }),
    ]);

    const estimate = await plan.estimate(WORKSPACE, 'a', 2);

    // 4 cases × 2 trials make 8 reviews at $0.003 each.
    expect(estimate).toEqual({ trials: 2, reviews: 8, estimated_cost_usd: expect.closeTo(0.024, 10), estimate_partial: false });
  });

  it('has no cost estimate when the agent has no finished run with a known cost', async () => {
    const { plan } = service([agent({ id: 'a', case_count: 3, basis: null })]);

    // The reviews are counted; the cost is unavailable.
    expect(await plan.estimate(WORKSPACE, 'a', 1)).toEqual({
      trials: 1,
      reviews: 3,
      estimated_cost_usd: null,
      estimate_partial: false,
    });
  });

  it('is undefined for an agent that is not in the workspace', async () => {
    const { plan } = service([agent({ id: 'a' })]);

    // Another workspace's agent, and an unknown one, are not found.
    expect(await plan.estimate('ws-other', 'a', 1)).toBeUndefined();
    expect(await plan.estimate(WORKSPACE, 'missing', 1)).toBeUndefined();
  });
});

describe('estimate of "Run all agents" (AC-22)', () => {
  it('sums the reviews and costs of the agents the run would start', async () => {
    const { plan } = service([
      agent({ id: 'a', case_count: 2, basis: [{ status: 'scored', cost_usd: 0.001 }] }),
      agent({ id: 'b', case_count: 3, basis: [{ status: 'scored', cost_usd: 0.002 }] }),
    ]);

    // 2×2 reviews at $0.001 plus 3×2 at $0.002.
    expect(await plan.estimateAll(WORKSPACE, 2)).toEqual({
      trials: 2,
      reviews: 10,
      estimated_cost_usd: expect.closeTo(0.016, 10),
      estimate_partial: false,
    });
  });

  it('leaves out disabled agents, agents without cases and agents with an active run', async () => {
    const { plan } = service([
      agent({ id: 'a', case_count: 2, basis: [{ status: 'scored', cost_usd: 0.001 }] }),
      agent({ id: 'disabled', enabled: false, case_count: 5, basis: null }),
      agent({ id: 'empty', case_count: 0, basis: null }),
      agent({ id: 'busy', active: true, case_count: 7, basis: null }),
    ]);

    // Only agent a would run; the skipped agents add no reviews and do not make the total partial.
    expect(await plan.estimateAll(WORKSPACE, 1)).toEqual({
      trials: 1,
      reviews: 2,
      estimated_cost_usd: expect.closeTo(0.002, 10),
      estimate_partial: false,
    });
  });

  it('marks the total partial when an agent that would run has no estimate', async () => {
    const { plan } = service([
      agent({ id: 'a', case_count: 2, basis: [{ status: 'scored', cost_usd: 0.001 }] }),
      agent({ id: 'b', case_count: 1, basis: null }),
    ]);

    // Agent b adds its reviews but no cost, so the total is partial.
    expect(await plan.estimateAll(WORKSPACE, 1)).toEqual({
      trials: 1,
      reviews: 3,
      estimated_cost_usd: expect.closeTo(0.002, 10),
      estimate_partial: true,
    });
  });
});

describe('"Run all agents" (AC-60)', () => {
  it('starts a run with the trial count for every enabled agent and reports the skipped agents with their reasons', async () => {
    const starter = new StubStarter({ empty: 'no_cases', busy: 'run_active' });
    const { plan } = service(
      [
        agent({ id: 'a' }),
        agent({ id: 'disabled', enabled: false }),
        agent({ id: 'empty', case_count: 0 }),
        agent({ id: 'busy', active: true }),
        agent({ id: 'b' }),
      ],
      starter,
    );

    const result = await plan.runAll(WORKSPACE, 3);

    // Agents a and b are started with three trials.
    expect(result.started.map((run) => [run.agent_id, run.trials])).toEqual([
      ['a', 3],
      ['b', 3],
    ]);
    // Each skipped agent is reported with its reason.
    expect(result.skipped).toEqual([
      { agent_id: 'disabled', agent_name: 'Agent disabled', reason: 'disabled' },
      { agent_id: 'empty', agent_name: 'Agent empty', reason: 'no_cases' },
      { agent_id: 'busy', agent_name: 'Agent busy', reason: 'run_active' },
    ]);
    // A disabled agent is never started; the others go through the run start, which decides the rest.
    expect(starter.calls.map((call) => call.agentId)).toEqual(['a', 'empty', 'busy', 'b']);
  });

  it('leaves out an agent deleted between the listing and its start', async () => {
    const { plan } = service([agent({ id: 'gone' }), agent({ id: 'a' })], new StubStarter({ gone: 'not_found' }));

    const result = await plan.runAll(WORKSPACE, 1);

    // The deleted agent is neither started nor skipped.
    expect(result.started.map((run) => run.agent_id)).toEqual(['a']);
    expect(result.skipped).toEqual([]);
  });

  it('starts nothing for a workspace without agents', async () => {
    const { plan, starter } = service([]);

    // No agent gives an empty answer and no start.
    expect(await plan.runAll(WORKSPACE, 1)).toEqual({ started: [], skipped: [] });
    expect(starter.calls).toEqual([]);
  });
});
