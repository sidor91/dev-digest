import { z } from 'zod';
import { Severity, Verdict } from './findings.js';
import { FindingRecord } from './review-api.js';

/**
 * A5 — Observability / Multi-agent contracts (L07).
 *
 * These contracts sit alongside A2's `review-api.ts` (the barrel re-exports them):
 *   - MultiRunLaunchRequest / MultiRunLaunchResponse  POST /pulls/:id/multi-agent-run
 *   - MultiRunRead (MultiRunColumn, MultiRunCluster, MultiRunTake)  GET /multi-agent-runs/:id
 *   - MultiRunLatest      GET /pulls/:id/multi-agent-runs/latest
 *   - AgentStats          per-agent quality aggregates (GET /agents/:id/stats)
 *   - CuratorResult       the cross-session memory curator outcome
 *
 * Shapes follow SPEC-2026-12-17-multi-agent-review, "Module interactions".
 * The single-document run trace itself stays in `contracts/trace.ts` (RunTrace).
 */

// ---------------------------------------------------------------------------
// Multi-Agent Review (multi-run)
// ---------------------------------------------------------------------------

/** Body of POST /pulls/:id/multi-agent-run: the agents to run, one to 50. */
export const MultiRunLaunchRequest = z.object({
  agent_ids: z.array(z.string()).min(1).max(50),
});
export type MultiRunLaunchRequest = z.infer<typeof MultiRunLaunchRequest>;

/** Status of an agent run of a multi-run. */
export const MultiRunRunStatus = z.enum(['queued', 'running', 'done', 'failed', 'cancelled']);
export type MultiRunRunStatus = z.infer<typeof MultiRunRunStatus>;

/** One started agent run of a launch; none has ended when the launch answers. */
export const MultiRunLaunchRun = z.object({
  run_id: z.string(),
  agent_id: z.string(),
  agent_name: z.string(),
  status: z.enum(['queued', 'running']),
});
export type MultiRunLaunchRun = z.infer<typeof MultiRunLaunchRun>;

/** Response of POST /pulls/:id/multi-agent-run. */
export const MultiRunLaunchResponse = z.object({
  id: z.string(),
  pr_id: z.string(),
  runs: z.array(MultiRunLaunchRun),
});
export type MultiRunLaunchResponse = z.infer<typeof MultiRunLaunchResponse>;

/** A saved finding of a multi-run with its author: the agent (null once deleted) and its agent run. */
export const MultiRunFinding = FindingRecord.extend({
  agent_id: z.string().nullable(),
  run_id: z.string(),
});
export type MultiRunFinding = z.infer<typeof MultiRunFinding>;

/** One agent run's column; `error` is its failure reason. */
export const MultiRunColumn = z.object({
  run_id: z.string(),
  agent_id: z.string().nullable(),
  agent_name: z.string(),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  status: MultiRunRunStatus,
  verdict: Verdict.nullable(),
  score: z.number().int().nullable(),
  summary: z.string().nullable(),
  duration_ms: z.number().int().nullable(),
  tokens_in: z.number().int().nullable(),
  tokens_out: z.number().int().nullable(),
  cost_usd: z.number().nonnegative().nullable(),
  cost_source: z.enum(['reported', 'estimated']).nullable(),
  error: z.string().nullable(),
  findings: z.array(MultiRunFinding),
});
export type MultiRunColumn = z.infer<typeof MultiRunColumn>;

/** One agent's stance on a cluster: its highest severity there, or no finding for a reason. */
export const MultiRunTakeValue = z.union([Severity, z.enum(['did_not_flag', 'failed', 'pending'])]);
export type MultiRunTakeValue = z.infer<typeof MultiRunTakeValue>;

export const MultiRunTake = z.object({
  run_id: z.string(),
  agent_id: z.string().nullable(),
  agent_name: z.string(),
  take: MultiRunTakeValue,
});
export type MultiRunTake = z.infer<typeof MultiRunTake>;

/** Findings of different agents about the same problem, computed on read; `key` is stable for the same set. */
export const MultiRunCluster = z.object({
  key: z.string(),
  file: z.string(),
  start_line: z.number().int(),
  end_line: z.number().int(),
  severity: Severity,
  title: z.string(),
  findings: z.array(MultiRunFinding),
  takes: z.array(MultiRunTake),
  conflict: z.boolean(),
});
export type MultiRunCluster = z.infer<typeof MultiRunCluster>;

/** Totals over the ended agent runs; no wall time while the multi-run is in progress. */
export const MultiRunTotals = z.object({
  wall_time_ms: z.number().int().nullable(),
  tokens_in: z.number().int(),
  tokens_out: z.number().int(),
  cost_usd: z.number().nonnegative().nullable(),
  cost_partial: z.boolean(),
});
export type MultiRunTotals = z.infer<typeof MultiRunTotals>;

/** Response of GET /multi-agent-runs/:id. */
export const MultiRunRead = z.object({
  id: z.string(),
  pr_id: z.string(),
  pr_number: z.number().int(),
  pr_title: z.string(),
  ran_at: z.string(),
  in_progress: z.boolean(),
  agent_count: z.number().int(),
  totals: MultiRunTotals,
  columns: z.array(MultiRunColumn),
  clusters: z.array(MultiRunCluster),
});
export type MultiRunRead = z.infer<typeof MultiRunRead>;

/** Response of GET /pulls/:id/multi-agent-runs/latest. */
export const MultiRunLatest = z.object({ id: z.string() });
export type MultiRunLatest = z.infer<typeof MultiRunLatest>;

// ---------------------------------------------------------------------------
// Per-agent Stats (GET /agents/:id/stats)
// ---------------------------------------------------------------------------

/** A single (date, value) point for a sparkline/trend. */
export const StatPoint = z.object({ label: z.string(), value: z.number() });
export type StatPoint = z.infer<typeof StatPoint>;

export const AgentStats = z.object({
  agent_id: z.string(),
  agent_name: z.string(),
  runs: z.number().int(),
  findings_total: z.number().int(),
  /** accept-rate is the headline quality signal. 0..1 over acted findings. */
  accepted: z.number().int(),
  dismissed: z.number().int(),
  pending: z.number().int(),
  accept_rate: z.number().nullable(),
  dismiss_rate: z.number().nullable(),
  avg_findings_per_run: z.number().nullable(),
  total_cost_usd: z.number().nullable(),
  avg_cost_usd: z.number().nullable(),
  avg_latency_ms: z.number().nullable(),
  findings_by_severity: z.object({
    CRITICAL: z.number().int(),
    WARNING: z.number().int(),
    SUGGESTION: z.number().int(),
  }),
  /** recent runs for a small trend chart (oldest→newest). */
  trend: z.array(StatPoint),
});
export type AgentStats = z.infer<typeof AgentStats>;

// ---------------------------------------------------------------------------
// Cross-session memory curator
// ---------------------------------------------------------------------------

/** A merge the curator performed (or would perform in dry-run). */
export const CuratorMerge = z.object({
  kept_id: z.string(),
  merged_ids: z.array(z.string()),
  content: z.string(),
  similarity: z.number(),
});
export type CuratorMerge = z.infer<typeof CuratorMerge>;

export const CuratorResult = z.object({
  scanned: z.number().int(),
  merges: z.array(CuratorMerge),
  removed: z.number().int(),
  dry_run: z.boolean(),
});
export type CuratorResult = z.infer<typeof CuratorResult>;
