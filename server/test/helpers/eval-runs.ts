import { createHash } from 'node:crypto';
import type {
  CaseReviewOutcome,
  CaseReviewRequest,
  CaseTrialResult,
  EvalRunStore,
  FreezeDecision,
  LiveRunInputs,
  ReviewEnginePort,
  RunCase,
  RunConfig,
  RunExecution,
  RunFinish,
  StartRunWrite,
  StoredRun,
  StoredRunDetail,
} from '../../src/modules/eval/application/ports.js';
import { failedRunCost, type RunCost } from '../../src/modules/eval/domain/run-outcome.js';
import type { RunLog } from '../../src/modules/eval/application/runs.js';

/**
 * Stub ports for the eval run use cases (T9). `MemoryRunStore` keeps runs as
 * a database would: what a start stores is a deep copy (`structuredClone`),
 * so later edits of the live agent data cannot reach a stored run.
 */

export const WORKSPACE = 'ws-1';
export const AGENT = 'agent-1';
export const STARTED_AT = new Date('2026-01-01T00:00:00Z');

/** `src/a.ts`, new-side lines 10 to 12 (no trailing newline, server INSIGHTS 2026-12-13). */
export const DIFF_A = [
  'diff --git a/src/a.ts b/src/a.ts',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -10,2 +10,3 @@',
  ' const a = 1;',
  '+const token = "sk-fake-0000";',
  ' const b = 2;',
].join('\n');

export function liveConfig(overrides: Partial<RunConfig> = {}): RunConfig {
  return {
    agent_version: 3,
    provider: 'openrouter',
    model: 'deepseek/deepseek-v4-flash',
    system_prompt: 'Find security issues.',
    strategy: 'single-pass',
    skills: [{ id: 'skill-1', name: 'Secrets', version: 2, body: 'Flag hard-coded keys.' }],
    ...overrides,
  };
}

export function liveCase(overrides: Partial<RunCase> = {}): RunCase {
  return {
    id: 'case-1',
    name: 'Hard-coded token',
    input_diff: DIFF_A,
    pr_title: 'Add the payments client',
    pr_description: 'Adds a client for the payments API.',
    expectations: [{ kind: 'must_find', file: 'src/a.ts', start_line: 11, end_line: 11 }],
    expect_no_findings: false,
    notes: null,
    source_finding_id: null,
    source_pr_id: null,
    created_at: '2025-12-01T00:00:00.000Z',
    updated_at: '2025-12-01T00:00:00.000Z',
    ...overrides,
  };
}

const EMPTY_METRICS = {
  recall: null,
  precision: null,
  grounding_pass_rate: null,
  invalid_citations: 0,
  case_trials_passed: 0,
  case_trials_scored: 0,
  case_trials_errored: 0,
};

/** An in-memory `EvalRunStore` over one live agent. */
export class MemoryRunStore implements EvalRunStore {
  live: LiveRunInputs;
  readonly runs = new Map<string, StoredRunDetail & { cases: RunCase[] }>();
  readonly finishes: { runId: string; finish: RunFinish }[] = [];
  /** Set to make `saveResult` report the run as gone from that call on (agent deleted). */
  goneAfterResults: number | undefined;
  private savedResults = 0;
  private nextId = 1;

  constructor(live: Partial<LiveRunInputs> = {}) {
    this.live = { config: liveConfig(), cases: [liveCase()], known_datasets: [], ...live };
  }

  async start(
    workspaceId: string,
    agentId: string,
    freeze: (live: LiveRunInputs) => FreezeDecision,
  ): Promise<StartRunWrite> {
    if (workspaceId !== WORKSPACE || agentId !== AGENT) return { kind: 'not_found' };
    if ([...this.runs.values()].some((run) => run.status === 'queued' || run.status === 'running')) {
      return { kind: 'run_active' };
    }
    const decision = freeze(this.live);
    if (decision.kind === 'no_cases') return { kind: 'no_cases' };
    const frozen = structuredClone(decision.run);
    if (frozen.dataset.is_new) this.live.known_datasets.push(frozen.dataset.version);
    const id = `run-${this.nextId++}`;
    const run: StoredRunDetail & { cases: RunCase[] } = {
      id,
      agent_id: agentId,
      agent_name: 'Security Reviewer',
      status: 'queued',
      failure_reason: null,
      trials: frozen.trials,
      dataset: frozen.dataset.version,
      case_count: frozen.cases.length,
      scoring_rule_version: frozen.scoring_rule_version,
      config: frozen.config,
      metrics: { ...EMPTY_METRICS },
      progress: { done: 0, total: frozen.cases.length * frozen.trials },
      cost_usd: null,
      cost_partial: false,
      started_at: frozen.started_at,
      finished_at: null,
      duration_ms: null,
      cases: frozen.cases,
      results: [],
    };
    this.runs.set(id, run);
    return { kind: 'started', run: this.summary(run) };
  }

  async loadExecution(runId: string): Promise<RunExecution | undefined> {
    const run = this.runs.get(runId);
    if (!run) return undefined;
    return structuredClone({
      id: run.id,
      agent_id: run.agent_id,
      trials: run.trials,
      config: run.config,
      cases: run.cases,
      started_at: run.started_at,
    });
  }

  async markRunning(runId: string): Promise<boolean> {
    const run = this.runs.get(runId);
    if (!run || run.status !== 'queued') return false;
    run.status = 'running';
    return true;
  }

  async saveResult(runId: string, result: CaseTrialResult): Promise<boolean> {
    if (this.goneAfterResults !== undefined && this.savedResults >= this.goneAfterResults) {
      this.runs.delete(runId);
    }
    const run = this.runs.get(runId);
    if (!run || run.status !== 'running') return false;
    this.savedResults += 1;
    run.results.push({ ...structuredClone(result), case_deleted: false });
    run.progress.done += 1;
    return true;
  }

  async finish(runId: string, finish: RunFinish): Promise<void> {
    this.finishes.push({ runId, finish });
    const run = this.runs.get(runId);
    if (!run || (run.status !== 'queued' && run.status !== 'running')) return;
    Object.assign(run, {
      status: finish.status,
      failure_reason: finish.failure_reason,
      metrics: finish.metrics,
      cost_usd: finish.cost_usd,
      cost_partial: finish.cost_partial,
      finished_at: finish.finished_at,
      duration_ms: finish.duration_ms,
    });
  }

  async failActive(reason: string, at: Date): Promise<number> {
    let count = 0;
    for (const run of this.runs.values()) {
      if (run.status !== 'queued' && run.status !== 'running') continue;
      Object.assign(run, { status: 'failed', failure_reason: reason, finished_at: at, ...this.storedCost(run) });
      count += 1;
    }
    return count;
  }

  async storedRunCost(runId: string): Promise<RunCost | undefined> {
    const run = this.runs.get(runId);
    return run ? this.storedCost(run) : undefined;
  }

  private storedCost(run: StoredRunDetail): RunCost {
    return failedRunCost(
      run.results.map((result) => result.cost_usd),
      run.progress.total,
    );
  }

  async get(workspaceId: string, runId: string): Promise<StoredRunDetail | undefined> {
    const run = this.runs.get(runId);
    if (workspaceId !== WORKSPACE || !run) return undefined;
    const { cases: _cases, ...detail } = run;
    return structuredClone(detail);
  }

  /** The run as `get` would show it, for assertions. */
  detail(runId: string): StoredRunDetail {
    const run = this.runs.get(runId);
    if (!run) throw new Error(`no run ${runId}`);
    const { cases: _cases, ...detail } = run;
    return detail;
  }

  private summary(run: StoredRunDetail): StoredRun {
    const { results: _results, ...summary } = run as StoredRunDetail & { cases?: unknown };
    delete (summary as { cases?: unknown }).cases;
    return structuredClone(summary);
  }
}

/** A review engine stub that answers each call with the next scripted answer. */
export class ScriptedEngine implements ReviewEnginePort {
  readonly requests: CaseReviewRequest[] = [];
  readonly prepared: string[] = [];
  /** Calls in flight at once, at most (AC-30: one at a time within a run). */
  maxConcurrent = 0;
  private running = 0;

  constructor(
    private readonly answers: ((request: CaseReviewRequest) => Promise<CaseReviewOutcome>)[],
    private readonly prepareError?: Error,
  ) {}

  async prepare(provider: string) {
    this.prepared.push(provider);
    if (this.prepareError) throw this.prepareError;
    return {
      review: async (request: CaseReviewRequest) => {
        this.requests.push(request);
        const answer = this.answers[this.requests.length - 1];
        if (!answer) throw new Error(`no scripted answer for call ${this.requests.length}`);
        this.running += 1;
        this.maxConcurrent = Math.max(this.maxConcurrent, this.running);
        try {
          return await answer(request);
        } finally {
          this.running -= 1;
        }
      },
    };
  }
}

/** A kept finding on `src/a.ts` at the given lines, in the engine's `Finding` shape. */
export function finding(start: number, end = start, file = 'src/a.ts') {
  return {
    id: `f-${file}-${start}`,
    severity: 'CRITICAL' as const,
    category: 'security' as const,
    title: 'Hard-coded secret',
    file,
    start_line: start,
    end_line: end,
    rationale: 'A key is committed.',
    confidence: 0.9,
  };
}

export const found = (cost: number | null = 0.0004): (() => Promise<CaseReviewOutcome>) =>
  async () => ({ kept: [finding(11)], dropped: [], cost_usd: cost });

export const failing = (message: string): (() => Promise<CaseReviewOutcome>) =>
  async () => {
    throw new Error(message);
  };

export function silentLog(): RunLog & { lines: { level: string; data: object; message: string }[] } {
  const lines: { level: string; data: object; message: string }[] = [];
  return {
    lines,
    info: (data, message) => lines.push({ level: 'info', data, message }),
    warn: (data, message) => lines.push({ level: 'warn', data, message }),
  };
}

/** A clock that stays at `STARTED_AT` until a test moves it. */
export function manualClock() {
  let current = STARTED_AT.getTime();
  return {
    now: () => new Date(current),
    advance: (ms: number) => {
      current += ms;
    },
  };
}

export const sha = (text: string) => createHash('sha256').update(text).digest('hex');
