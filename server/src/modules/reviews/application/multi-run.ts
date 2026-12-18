/**
 * Multi-run use cases (spec SPEC-2026-12-17-multi-agent-review, plan T6):
 * launch several agents on one pull request as one multi-run, read its
 * columns, clusters with takes and totals, and find a pull request's latest
 * multi-run. Clusters are computed from the saved findings on every read and
 * never stored (AC-25).
 */
import {
  clusterFindings,
  isConflict,
  multiRunTotals,
  takesFor,
  type AgentRunStatus,
  type ClusterFinding,
  type MultiRunTotals,
  type RosterRun,
  type Severity,
  type Take,
} from '../domain/multi-run/index.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An id compared with a `uuid` column must have the UUID shape, or Postgres fails the query (22P02). */
export function isUuid(value: string): boolean {
  return UUID.test(value);
}

/** The column name of an agent that no longer exists and left no trace (plan A8). */
export const DELETED_AGENT_NAME = 'Deleted agent';

// ---------------------------------------------------------------------------
// Launch
// ---------------------------------------------------------------------------

export interface LaunchAgent {
  id: string;
  name: string;
}

export interface LaunchedMultiRun {
  multiRunId: string;
  runs: { run_id: string; agent_id: string; agent_name: string; status: 'queued' | 'running' }[];
}

export interface MultiRunLaunchPorts<A extends LaunchAgent, C> {
  /** The workspace's agents among `ids` (lowercase UUIDs), enabled or not. */
  findAgents(workspaceId: string, ids: string[]): Promise<A[]>;
  pullExists(workspaceId: string, prId: string): Promise<boolean>;
  /** Create the multi-run and its agent runs in target order and start them in the background. */
  start(workspaceId: string, prId: string, agents: A[], context: C): Promise<LaunchedMultiRun>;
}

export type MultiRunLaunchResult =
  | { kind: 'launched'; launch: LaunchedMultiRun }
  | { kind: 'agent_not_found' }
  | { kind: 'pull_not_found' };

/**
 * Checks every input before anything is written: each agent id must be an
 * agent of the workspace (AC-4), then the pull request must exist (AC-6).
 * A repeated agent runs once, at its first position (AC-5). Disabled agents
 * run like enabled ones (AC-7).
 */
export function createLaunchMultiRun<A extends LaunchAgent, C>(ports: MultiRunLaunchPorts<A, C>) {
  return async (
    input: { workspaceId: string; prId: string; agentIds: readonly string[] },
    context: C,
  ): Promise<MultiRunLaunchResult> => {
    const ids = [...new Set(input.agentIds.map((id) => id.toLowerCase()))];
    if (!ids.every(isUuid)) return { kind: 'agent_not_found' };
    const found = new Map((await ports.findAgents(input.workspaceId, ids)).map((agent) => [agent.id.toLowerCase(), agent]));
    const agents = ids.map((id) => found.get(id));
    if (agents.some((agent) => !agent)) return { kind: 'agent_not_found' };
    if (!await ports.pullExists(input.workspaceId, input.prId)) return { kind: 'pull_not_found' };
    return { kind: 'launched', launch: await ports.start(input.workspaceId, input.prId, agents as A[], context) };
  };
}

// ---------------------------------------------------------------------------
// Results read
// ---------------------------------------------------------------------------

/** The fields of a saved finding the read needs; the store passes the whole record through. */
export type MultiRunFindingInput = Omit<ClusterFinding, 'run_id'>;

/** One remaining agent run of the multi-run as stored. */
export interface StoredMultiRunRun<F extends MultiRunFindingInput> {
  run_id: string;
  /** Null once the agent is deleted. */
  agent_id: string | null;
  /** The agent's current name; null once the agent is deleted. */
  agent_name: string | null;
  /** `config.agent` of the run's trace, when the run has a trace. */
  trace_agent_name: string | null;
  provider: string | null;
  model: string | null;
  status: string | null;
  verdict: string | null;
  score: number | null;
  summary: string | null;
  duration_ms: number | null;
  tokens_in: number | null;
  tokens_out: number | null;
  cost_usd: number | null;
  cost_source: 'reported' | 'estimated' | null;
  error: string | null;
  finished_at: Date | null;
  /** Number of `model_calls` entries in the run's trace. */
  model_call_count: number;
  /** The trace's PR Intent usage, when the trace has one. */
  intent: { cache_hit: boolean; cost_usd: number | null } | null;
  findings: F[];
}

export interface StoredMultiRun<F extends MultiRunFindingInput> {
  id: string;
  pr_id: string;
  pr_number: number;
  pr_title: string;
  ran_at: Date;
  /** The remaining agent runs in multi-run order; deleted runs are absent (AC-68). */
  runs: StoredMultiRunRun<F>[];
}

/** The part of the request logger the read needs, to report a saved finding it had to leave out. */
export interface ReadLog {
  warn(details: object, message: string): void;
}

export interface MultiRunReadPorts<F extends MultiRunFindingInput> {
  /**
   * The workspace's multi-run with its runs, their reviews and findings; undefined when absent.
   * A saved finding the wire contract cannot describe is left out and reported to `log`.
   */
  load(workspaceId: string, id: string, log?: ReadLog): Promise<StoredMultiRun<F> | undefined>;
}

export type AuthoredFinding<F> = F & { agent_id: string | null; run_id: string };

export interface MultiRunColumnView<F> {
  run_id: string;
  agent_id: string | null;
  agent_name: string;
  provider: string | null;
  model: string | null;
  status: AgentRunStatus;
  verdict: string | null;
  score: number | null;
  summary: string | null;
  duration_ms: number | null;
  tokens_in: number | null;
  tokens_out: number | null;
  cost_usd: number | null;
  cost_source: 'reported' | 'estimated' | null;
  error: string | null;
  findings: AuthoredFinding<F>[];
}

export interface MultiRunClusterView<F> {
  key: string;
  file: string;
  start_line: number;
  end_line: number;
  severity: Severity;
  title: string;
  findings: AuthoredFinding<F>[];
  takes: { run_id: string; agent_id: string | null; agent_name: string; take: Take }[];
  conflict: boolean;
}

export interface MultiRunView<F> {
  id: string;
  pr_id: string;
  pr_number: number;
  pr_title: string;
  ran_at: string;
  in_progress: boolean;
  agent_count: number;
  totals: Omit<MultiRunTotals, 'in_progress'>;
  columns: MultiRunColumnView<F>[];
  clusters: MultiRunClusterView<F>[];
}

const RUN_STATUSES: ReadonlySet<string> = new Set<AgentRunStatus>(['queued', 'running', 'done', 'failed', 'cancelled']);

/** A stored status outside the known set has ended without a result. */
function runStatus(status: string | null): AgentRunStatus {
  return status && RUN_STATUSES.has(status) ? (status as AgentRunStatus) : 'failed';
}

/** Plan A8: the agent's current name, else the name saved in the trace, else "Deleted agent". */
function columnName(run: StoredMultiRunRun<MultiRunFindingInput>): string {
  return (run.agent_id ? run.agent_name : null) ?? run.trace_agent_name ?? DELETED_AGENT_NAME;
}

function toView<F extends MultiRunFindingInput>(stored: StoredMultiRun<F>): MultiRunView<F> {
  const columns: MultiRunColumnView<F>[] = stored.runs.map((run) => ({
    run_id: run.run_id,
    agent_id: run.agent_id,
    agent_name: columnName(run),
    provider: run.provider,
    model: run.model,
    status: runStatus(run.status),
    verdict: run.verdict,
    score: run.score,
    summary: run.summary,
    duration_ms: run.duration_ms,
    tokens_in: run.tokens_in,
    tokens_out: run.tokens_out,
    cost_usd: run.cost_usd,
    cost_source: run.cost_source,
    error: run.error,
    findings: run.findings.map((finding) => ({ ...finding, agent_id: run.agent_id, run_id: run.run_id })),
  }));
  const byRun = new Map(columns.map((column) => [column.run_id, column]));
  const roster: RosterRun[] = columns.map(({ run_id, status }) => ({ run_id, status }));

  const clusters = clusterFindings(columns.flatMap(({ findings }) => findings), roster.map(({ run_id }) => run_id))
    .map((cluster): MultiRunClusterView<F> => {
      const takes = takesFor(cluster.findings, roster).map(({ run_id, take }) => {
        const column = byRun.get(run_id)!;
        return { run_id, agent_id: column.agent_id, agent_name: column.agent_name, take };
      });
      return { ...cluster, takes, conflict: isConflict(takes.map(({ take }) => take)) };
    });

  const { in_progress, ...totals } = multiRunTotals(stored.ran_at, stored.runs.map((run) => ({
    status: runStatus(run.status),
    tokens_in: run.tokens_in,
    tokens_out: run.tokens_out,
    cost_usd: run.cost_usd,
    finished_at: run.finished_at,
    duration_ms: run.duration_ms,
    model_call_count: run.model_call_count,
    intent: run.intent,
  })));

  return {
    id: stored.id,
    pr_id: stored.pr_id,
    pr_number: stored.pr_number,
    pr_title: stored.pr_title,
    ran_at: stored.ran_at.toISOString(),
    in_progress,
    agent_count: columns.length,
    totals,
    columns,
    clusters,
  };
}

/** AC-18 to AC-21, AC-25, AC-68: undefined when the id is not a UUID or names no multi-run of the workspace (AC-19). */
export function createReadMultiRun<F extends MultiRunFindingInput>(ports: MultiRunReadPorts<F>) {
  return async (workspaceId: string, id: string, log?: ReadLog): Promise<MultiRunView<F> | undefined> => {
    if (!isUuid(id)) return undefined;
    const stored = await ports.load(workspaceId, id, log);
    return stored && toView(stored);
  };
}

// ---------------------------------------------------------------------------
// Latest
// ---------------------------------------------------------------------------

export interface MultiRunLatestPorts {
  pullExists(workspaceId: string, prId: string): Promise<boolean>;
  /** The newest multi-run of the pull request by launch time. */
  latestId(workspaceId: string, prId: string): Promise<string | undefined>;
}

export type MultiRunLatestResult =
  | { kind: 'found'; id: string }
  | { kind: 'none' }
  | { kind: 'pull_not_found' };

/** AC-22: the newest multi-run's id, or none; a pull request outside the workspace is not found. */
export function createLatestMultiRun(ports: MultiRunLatestPorts) {
  return async (workspaceId: string, prId: string): Promise<MultiRunLatestResult> => {
    if (!await ports.pullExists(workspaceId, prId)) return { kind: 'pull_not_found' };
    const id = await ports.latestId(workspaceId, prId);
    return id ? { kind: 'found', id } : { kind: 'none' };
  };
}
