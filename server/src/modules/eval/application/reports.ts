import {
  caseChanges,
  orderRuns,
  promoteState,
  runDeltas,
  skillChanges,
  type CaseChange,
  type CaseCopy,
  type CaseTrialPass,
  type CurrentAgentConfig,
  type PromoteState,
  type RunDeltas,
  type SkillChange,
} from '../domain/comparison.js';
import {
  caseRunResult,
  dashboardAlert,
  latestFinished,
  newestFirst,
  periodStart,
  previousComparable,
  runsInPeriod,
  skillsChangedRuns,
  trendRuns,
  type CaseRunResult,
  type CaseTrialOutcome,
  type DashboardAlert,
} from '../domain/history.js';
import type { Clock, RunConfig, StoredRun } from './ports.js';

/** The configuration copy of a run as reports read it: the skills without their texts. */
export type ReportConfig = Omit<RunConfig, 'skills'> & { skills: { id: string; name: string; version: number }[] };

/** A stored run as reports read it; a `StoredRun` is one. */
export type ReportRun = Omit<StoredRun, 'config'> & { config: ReportConfig };

/** A run with the asterisk of AC-47. */
export type FlaggedRun<T extends ReportRun = ReportRun> = T & { skills_changed_since_same_version: boolean };

export interface ReportAgent {
  id: string;
  name: string;
  model: string;
  enabled: boolean;
}

/** A run with its case copies (saved id and name) and its stored case-trials, for AC-50. */
export interface ComparisonSource {
  run: ReportRun;
  cases: CaseCopy[];
  results: CaseTrialPass[];
}

/** The agent a Promote would change, and which of the run's skills still exist (AC-54, AC-56). */
export interface PromoteTarget {
  agent: CurrentAgentConfig;
  existing_skill_ids: Set<string>;
}

/** Workspace-scoped reads of runs, cases and agents for history, comparison and dashboards. */
export interface EvalReportReader {
  /** Undefined when the agent is not in the workspace. */
  agent(workspaceId: string, agentId: string): Promise<ReportAgent | undefined>;
  /** The agents with at least one eval case or run (AC-59), by name. */
  dashboardAgents(workspaceId: string): Promise<ReportAgent[]>;
  /** Every run of the agents, or of the whole workspace when no ids are given, of any status and age. */
  runs(workspaceId: string, agentIds?: readonly string[]): Promise<ReportRun[]>;
  /** Undefined when the run is not in the workspace. */
  comparisonSource(workspaceId: string, runId: string): Promise<ComparisonSource | undefined>;
  /** The current names of the cases that still exist. */
  caseNames(workspaceId: string, caseIds: readonly string[]): Promise<Map<string, string>>;
  /** Undefined when the agent is not in the workspace. */
  promoteTarget(workspaceId: string, agentId: string, skillIds: readonly string[]): Promise<PromoteTarget | undefined>;
  /** The case-trials of the agent's latest succeeded run; empty without one. */
  latestFinishedTrials(workspaceId: string, agentId: string): Promise<CaseTrialOutcome[]>;
}

export interface EvalComparisonReport {
  base: FlaggedRun;
  head: FlaggedRun;
  same_dataset: boolean;
  same_scoring_rule: boolean;
  deltas: RunDeltas;
  skills_changed: SkillChange[];
  case_changes: CaseChange[];
  promote: { base: PromoteState; head: PromoteState };
}

export type CompareResult =
  | { kind: 'compared'; comparison: EvalComparisonReport }
  | { kind: 'not_found' }
  | { kind: 'different_agents' };

export interface AgentDashboardReport {
  agent_id: string;
  period_days: number;
  latest: FlaggedRun | null;
  previous_comparable: FlaggedRun | null;
  alert: DashboardAlert | null;
  /** The finished runs of the period in start order (AC-64). */
  trend: FlaggedRun[];
  /** The runs of the period, newest first (AC-46). */
  runs: FlaggedRun[];
}

export interface DashboardOverviewReport {
  period_days: number;
  agents: (ReportAgent & { latest: FlaggedRun | null; latest_finished: FlaggedRun | null; recall_trend: (number | null)[] })[];
  recent_runs: FlaggedRun[];
}

/** The most runs the Eval Dashboard lists under "Recent eval runs". */
export const RECENT_RUNS_LIMIT = 10;

export interface EvalReportDeps {
  reader: EvalReportReader;
  clock: Clock;
}

/**
 * The read side of the eval pipeline (AC-46, AC-47, AC-49..AC-52, AC-54,
 * AC-57, AC-59, AC-61..AC-67). Each run carries the asterisk of AC-47, which
 * is computed over every run of its agent, since the previous run of the
 * same agent version may be older than the period. Every read is scoped to
 * the workspace.
 */
export class EvalReportService {
  constructor(private readonly deps: EvalReportDeps) {}

  /** The runs with the asterisk of AC-47. */
  async flag<T extends ReportRun>(workspaceId: string, runs: readonly T[]): Promise<FlaggedRun<T>[]> {
    if (runs.length === 0) return [];
    const agentIds = [...new Set(runs.map((run) => run.agent_id))];
    const changed = skillsChangedRuns(await this.deps.reader.runs(workspaceId, agentIds));
    return runs.map((run) => ({ ...run, skills_changed_since_same_version: changed.has(run.id) }));
  }

  /** AC-46: the agent's runs of the period, newest first; undefined when the agent is not in the workspace. */
  async history(workspaceId: string, agentId: string, days: number): Promise<FlaggedRun[] | undefined> {
    if (!(await this.deps.reader.agent(workspaceId, agentId))) return undefined;
    const all = withFlags(await this.deps.reader.runs(workspaceId, [agentId]));
    return runsInPeriod(all, this.since(days));
  }

  /**
   * AC-49..AC-52, AC-54, AC-56: the two runs, older first, with deltas,
   * version checks, skill and case changes and the Promote states. Runs of
   * two agents are not compared.
   */
  async compare(workspaceId: string, firstId: string, secondId: string): Promise<CompareResult> {
    const { reader } = this.deps;
    const [first, second] = await Promise.all([
      reader.comparisonSource(workspaceId, firstId),
      reader.comparisonSource(workspaceId, secondId),
    ]);
    if (!first || !second) return { kind: 'not_found' };
    if (first.run.agent_id !== second.run.agent_id) return { kind: 'different_agents' };
    const [older] = orderRuns(first.run, second.run);
    const [base, head] = older === first.run ? [first, second] : [second, first];

    const agentId = base.run.agent_id;
    const skillIds = [...new Set([...base.run.config.skills, ...head.run.config.skills].map((skill) => skill.id))];
    const caseIds = [...new Set([...base.cases, ...head.cases].map((copy) => copy.id))];
    const [flagged, names, target] = await Promise.all([
      this.flag(workspaceId, [base.run, head.run]),
      reader.caseNames(workspaceId, caseIds),
      reader.promoteTarget(workspaceId, agentId, skillIds),
    ]);
    // The agent was deleted between the reads; its runs went with it.
    if (!target) return { kind: 'not_found' };
    const promote = (run: ReportRun) => promoteState(run.config, target.agent, target.existing_skill_ids);

    return {
      kind: 'compared',
      comparison: {
        base: flagged[0]!,
        head: flagged[1]!,
        same_dataset: base.run.dataset.fingerprint === head.run.dataset.fingerprint,
        same_scoring_rule: base.run.scoring_rule_version === head.run.scoring_rule_version,
        deltas: runDeltas(base.run, head.run),
        skills_changed: skillChanges(base.run.config.skills, head.run.config.skills),
        case_changes: caseChanges(
          { trials: base.run.trials, cases: base.cases, results: base.results },
          { trials: head.run.trials, cases: head.cases, results: head.results },
          names,
        ),
        promote: { base: promote(base.run), head: promote(head.run) },
      },
    };
  }

  /**
   * AC-61..AC-67: the latest finished run, the previous comparable one and
   * the banner are taken over all the agent's runs, so a quiet period still
   * shows the agent's current state; the trend and the run list cover the
   * period. Undefined when the agent is not in the workspace.
   */
  async agentDashboard(workspaceId: string, agentId: string, days: number): Promise<AgentDashboardReport | undefined> {
    if (!(await this.deps.reader.agent(workspaceId, agentId))) return undefined;
    const all = withFlags(await this.deps.reader.runs(workspaceId, [agentId]));
    const since = this.since(days);
    const latest = latestFinished(all);
    return {
      agent_id: agentId,
      period_days: days,
      latest: latest ?? null,
      previous_comparable: (latest && previousComparable(all, latest)) ?? null,
      alert: dashboardAlert(all),
      trend: trendRuns(all, since),
      runs: runsInPeriod(all, since),
    };
  }

  /**
   * AC-59: every agent with at least one case or run, with its latest run of
   * any status (the row's status), its latest succeeded run (the row's
   * metrics; user decision, review round 1 R-C8) and the recall of its
   * finished runs in the period, oldest first; and the period's most recent
   * runs of all agents, newest first.
   */
  async overview(workspaceId: string, days: number): Promise<DashboardOverviewReport> {
    const [agents, runs] = await Promise.all([
      this.deps.reader.dashboardAgents(workspaceId),
      this.deps.reader.runs(workspaceId),
    ]);
    const all = withFlags(runs);
    const since = this.since(days);
    return {
      period_days: days,
      agents: agents.map((agent) => {
        const own = all.filter((run) => run.agent_id === agent.id);
        return {
          ...agent,
          latest: newestFirst(own)[0] ?? null,
          latest_finished: latestFinished(own) ?? null,
          recall_trend: trendRuns(own, since).map((run) => run.metrics.recall),
        };
      }),
      recent_runs: runsInPeriod(all, since).slice(0, RECENT_RUNS_LIMIT),
    };
  }

  /** AC-57: each case's result in the agent's latest finished run. */
  async caseResults(workspaceId: string, agentId: string, caseIds: readonly string[]): Promise<Map<string, CaseRunResult>> {
    const trials = caseIds.length === 0 ? [] : await this.deps.reader.latestFinishedTrials(workspaceId, agentId);
    return new Map(caseIds.map((caseId) => [caseId, caseRunResult(trials, caseId)]));
  }

  private since(days: number): Date {
    return periodStart(this.deps.clock.now(), days);
  }
}

/** The runs, which hold every run of their agents, each with the asterisk of AC-47. */
function withFlags<T extends ReportRun>(runs: readonly T[]): FlaggedRun<T>[] {
  const changed = skillsChangedRuns(runs);
  return runs.map((run) => ({ ...run, skills_changed_since_same_version: changed.has(run.id) }));
}
