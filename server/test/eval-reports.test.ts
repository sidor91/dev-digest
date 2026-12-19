import { describe, expect, it } from 'vitest';
import {
  EvalReportService,
  RECENT_RUNS_LIMIT,
  type EvalReportReader,
  type ReportRun,
} from '../src/modules/eval/application/reports.js';

/**
 * The workspace Eval Dashboard's "Recent eval runs" (AC-59): the period's
 * most recent runs of all agents, newest first, capped at 10. The reader is a
 * stub port and the clock is fixed.
 */

const NOW = new Date('2026-12-14T12:00:00Z');
const HOUR_MS = 3_600_000;

function run(id: string, hoursAgo: number): ReportRun {
  return {
    id,
    agent_id: 'agent-1',
    agent_name: 'Security Reviewer',
    status: 'succeeded',
    failure_reason: null,
    trials: 1,
    dataset: { number: 1, fingerprint: 'fp-a' },
    case_count: 8,
    scoring_rule_version: 'file-line-overlap/1',
    config: { agent_version: 1, provider: 'openai', model: 'gpt-test', system_prompt: '', strategy: 'auto', skills: [] },
    metrics: {
      recall: 0.8,
      precision: 0.9,
      grounding_pass_rate: 1,
      invalid_citations: 0,
      case_trials_passed: 8,
      case_trials_scored: 8,
      case_trials_errored: 0,
    },
    progress: { done: 8, total: 8 },
    cost_usd: 0.1,
    cost_partial: false,
    started_at: new Date(NOW.getTime() - hoursAgo * HOUR_MS),
    finished_at: new Date(NOW.getTime() - hoursAgo * HOUR_MS + 60_000),
    duration_ms: 60_000,
  };
}

function serviceWith(runs: ReportRun[]): EvalReportService {
  const reader: EvalReportReader = {
    agent: async () => undefined,
    dashboardAgents: async () => [{ id: 'agent-1', name: 'Security Reviewer', model: 'gpt-test', enabled: true }],
    // The stored order is not the contract: the service sorts.
    runs: async () => runs,
    comparisonSource: async () => undefined,
    caseNames: async () => new Map(),
    promoteTarget: async () => undefined,
    latestFinishedTrials: async () => [],
  };
  return new EvalReportService({ reader, clock: { now: () => NOW } });
}

describe('EvalReportService.overview: recent runs of the Eval Dashboard (AC-59)', () => {
  it('lists the 10 newest runs of the period, newest first, when the period holds 12', async () => {
    // Run r1 started 1 hour ago, r12 started 12 hours ago; the reader returns them oldest first.
    const runs = Array.from({ length: 12 }, (_, i) => run(`r${i + 1}`, i + 1)).reverse();

    const overview = await serviceWith(runs).overview('ws-1', 30);

    // The dashboard shows at most 10 recent runs: r11 and r12, the two oldest, are left out.
    expect(overview.recent_runs.map((r) => r.id)).toEqual([
      'r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8', 'r9', 'r10',
    ]);
    // The cap is 10.
    expect(RECENT_RUNS_LIMIT).toBe(10);
  });

  it('lists every run of the period when it holds exactly 10', async () => {
    const runs = Array.from({ length: 10 }, (_, i) => run(`r${i + 1}`, i + 1));

    const overview = await serviceWith(runs).overview('ws-1', 30);

    // The boundary: 10 runs are all shown, newest first.
    expect(overview.recent_runs.map((r) => r.id)).toEqual(runs.map((r) => r.id));
  });

  it('leaves out runs older than the period before the cap applies', async () => {
    const runs = [run('new', 1), run('old', 24 * 40)];

    const overview = await serviceWith(runs).overview('ws-1', 30);

    // A run started 40 days ago is outside a 30-day period.
    expect(overview.recent_runs.map((r) => r.id)).toEqual(['new']);
  });
});
