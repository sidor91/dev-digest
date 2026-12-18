/* Test data builders for the multi-agent results page: a multi-run read as the server answers
   `GET /multi-agent-runs/:id`. Used only by tests. */
import type {
  MultiRunCluster,
  MultiRunColumn,
  MultiRunFinding,
  MultiRunRead,
} from "@devdigest/shared";

export function finding(
  id: string,
  runId: string,
  overrides: Partial<MultiRunFinding> = {},
): MultiRunFinding {
  return {
    id,
    run_id: runId,
    agent_id: `agent-${runId}`,
    review_id: `review-${runId}`,
    severity: "WARNING",
    category: "bug",
    title: `Finding ${id}`,
    file: "src/api.ts",
    start_line: 10,
    end_line: 12,
    rationale: "Because.",
    suggestion: null,
    confidence: 0.8,
    accepted_at: null,
    dismissed_at: null,
    ...overrides,
  };
}

export function column(
  runId: string,
  agentName: string,
  overrides: Partial<MultiRunColumn> = {},
): MultiRunColumn {
  return {
    run_id: runId,
    agent_id: `agent-${runId}`,
    agent_name: agentName,
    provider: "openai",
    model: "gpt-4.1",
    status: "done",
    verdict: "comment",
    score: 72,
    summary: "Looks fine.",
    duration_ms: 8_200,
    tokens_in: 1_000,
    tokens_out: 200,
    cost_usd: 0.05,
    cost_source: "reported",
    error: null,
    findings: [],
    ...overrides,
  };
}

export function cluster(
  key: string,
  findings: MultiRunFinding[],
  overrides: Partial<MultiRunCluster> = {},
): MultiRunCluster {
  const first = findings[0]!;
  return {
    key,
    file: first.file,
    start_line: first.start_line,
    end_line: first.end_line,
    severity: first.severity,
    title: first.title,
    findings,
    takes: [],
    conflict: false,
    ...overrides,
  };
}

export function multiRun(overrides: Partial<MultiRunRead> = {}): MultiRunRead {
  return {
    id: "mr1",
    pr_id: "pr1",
    pr_number: 482,
    pr_title: "Add rate limiting to public API endpoints",
    ran_at: "2026-12-18T10:00:00.000Z",
    in_progress: false,
    agent_count: 2,
    totals: {
      wall_time_ms: 9_400,
      tokens_in: 2_000,
      tokens_out: 400,
      cost_usd: 0.1,
      cost_partial: false,
    },
    columns: [column("r1", "Security"), column("r2", "Performance")],
    clusters: [],
    ...overrides,
  };
}
