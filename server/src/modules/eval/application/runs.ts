import { assignDatasetNumber, datasetFingerprint, type HashText } from '../domain/dataset-version.js';
import { runCost, runEnd, type RunCost } from '../domain/run-outcome.js';
import { runMetrics, SCORING_RULE_VERSION, scoreCaseTrial, type CaseTrialRecord } from '../domain/scoring.js';
import type {
  CaseReviewer,
  CaseReviewOutcome,
  CaseTrialResult,
  Clock,
  EvalRunStore,
  FreezeDecision,
  LiveRunInputs,
  ReviewEnginePort,
  RunCase,
  RunConfig,
  RunExecution,
  RunFinish,
  StoredRun,
  StoredRunDetail,
} from './ports.js';

/** The limit of one case-trial (AC-32). */
export const CASE_TRIAL_TIMEOUT_MS = 5 * 60_000;
export const TIMED_OUT_REASON = 'Timed out after 5 minutes';
/** The reason a run left queued or running by a stopped API gets on the next start (AC-34). */
export const INTERRUPTED_REASON = 'Interrupted';
/** The reason of a run the executor could not finish because of a fault of its own, such as a database error. */
export const INTERNAL_ERROR_REASON = 'The run stopped because of an internal error';
/** Error texts come from providers and the engine; a stored reason keeps at most this many characters. */
const MAX_REASON_LENGTH = 500;

/** A case one case-trial runs: a run's copy, or the editor content of a trial run, which has no id until saved. */
export type CaseUnderTrial = Pick<
  RunCase,
  'name' | 'input_diff' | 'pr_title' | 'pr_description' | 'expectations' | 'expect_no_findings'
> & { id: string | null };

/** A case-trial result whose case may be unsaved (trial runs, AC-20). */
export type TrialResult = Omit<CaseTrialResult, 'case_id'> & { case_id: string | null };

export type StartRunResult =
  | { kind: 'started'; run: StoredRun }
  | { kind: 'not_found' }
  | { kind: 'no_cases' }
  | { kind: 'run_active' };

/** Log lines carry ids and counts only, never case diffs, PR text or error texts (spec, Edge cases). */
export interface RunLog {
  info(data: object, message: string): void;
  warn(data: object, message: string): void;
}

export interface EvalRunDeps {
  store: EvalRunStore;
  engine: ReviewEnginePort;
  clock: Clock;
  hash: HashText;
  log: RunLog;
}

type Attempt = { kind: 'done'; outcome: CaseReviewOutcome } | { kind: 'errored'; reason: string };

/** Thrown by `checkCancelled` once a case-trial is past its limit or the API is closing. */
class CaseTrialStopped extends Error {
  constructor() {
    super('The case-trial was stopped');
    this.name = 'CaseTrialStopped';
  }
}

function reasonOf(error: unknown): string {
  const message = error instanceof Error && error.message.trim() ? error.message.trim() : 'The review failed';
  return message.length > MAX_REASON_LENGTH ? `${message.slice(0, MAX_REASON_LENGTH - 1)}…` : message;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

const NO_METRICS = runMetrics([]);

/**
 * Eval runs (AC-23..AC-35, AC-43..AC-45). A start freezes the agent's cases
 * and configuration in the store's start transaction and answers at once;
 * the run then executes in the background. The case-trials of one run run
 * one after another; each run is its own promise, so runs of different
 * agents run in parallel (AC-30).
 */
export class EvalRunService {
  private readonly inflight = new Set<Promise<unknown>>();
  private closing = false;

  constructor(private readonly deps: EvalRunDeps) {}

  async start(workspaceId: string, agentId: string, trials: number): Promise<StartRunResult> {
    const result = await this.deps.store.start(workspaceId, agentId, (live) => this.freeze(live, trials));
    if (result.kind === 'started') this.launch(result.run);
    return result;
  }

  /**
   * A trial run (AC-20, AC-21): one case-trial of `subject` with `config`,
   * the inputs of AC-26 and the limit of AC-32, outside any run. Nothing is
   * stored, and it does not wait for runs (AC-30). It is tracked like a run,
   * so shutdown waits for it and stops it before its next model call. A
   * provider that cannot be resolved gives an errored result with the reason.
   */
  runOnce(config: RunConfig, subject: CaseUnderTrial): Promise<TrialResult> {
    const work = this.trialOnce(config, subject);
    this.track(work);
    return work;
  }

  get(workspaceId: string, runId: string): Promise<StoredRunDetail | undefined> {
    return this.deps.store.get(workspaceId, runId);
  }

  /** AC-34: at startup, every queued or running run was left by a stopped API. */
  sweepInterrupted(): Promise<number> {
    return this.deps.store.failActive(INTERRUPTED_REASON, this.deps.clock.now());
  }

  /** Stops runs before their next case-trial; the sweep of the next start marks them interrupted. */
  close(): void {
    this.closing = true;
  }

  /** Settles when no run and no abandoned case-trial is in flight. */
  async idle(): Promise<void> {
    while (this.inflight.size > 0) await Promise.allSettled([...this.inflight]);
  }

  /** AC-23, AC-28, AC-45: the copies a run keeps; deep copies, so nothing the caller holds can change them. */
  private freeze(live: LiveRunInputs, trials: number): FreezeDecision {
    if (live.cases.length === 0) return { kind: 'no_cases' };
    const cases = structuredClone(live.cases);
    const fingerprint = datasetFingerprint(cases, this.deps.hash);
    return {
      kind: 'frozen',
      run: {
        config: structuredClone(live.config),
        cases,
        dataset: assignDatasetNumber(fingerprint, live.known_datasets),
        scoring_rule_version: SCORING_RULE_VERSION,
        trials,
        started_at: this.deps.clock.now(),
      },
    };
  }

  private launch(run: StoredRun): void {
    this.track(
      this.execute(run.id).catch(async (error: unknown) => {
        this.deps.log.warn({ runId: run.id, agentId: run.agent_id, error: errorName(error) }, 'eval run stopped by an internal error');
        // AC-43: the case-trials stored before the fault were paid for; if they cannot be read, the run ends with no cost.
        const cost = await this.deps.store.storedRunCost(run.id).catch(() => undefined);
        await this.deps.store
          .finish(run.id, this.failedWithoutResults(INTERNAL_ERROR_REASON, run.started_at, cost))
          .catch(() => undefined);
      }),
    );
  }

  private track(promise: Promise<unknown>): void {
    this.inflight.add(promise);
    const remove = () => this.inflight.delete(promise);
    promise.then(remove, remove);
  }

  /** Runs every copied case `trials` times, in sequence, from the run's copies only (AC-24, AC-25, AC-30). */
  private async execute(runId: string): Promise<void> {
    const { store, log } = this.deps;
    // A run whose agent was deleted is gone with it (cascade); it stops quietly.
    const run = await store.loadExecution(runId);
    if (!run) return;
    let reviewer: CaseReviewer;
    try {
      reviewer = await this.deps.engine.prepare(run.config.provider);
    } catch (error) {
      // AC-31: no provider, no case results.
      await store.finish(runId, this.failedWithoutResults(reasonOf(error), run.started_at));
      log.info({ runId, agentId: run.agent_id, status: 'failed' }, 'eval run failed: provider unavailable');
      return;
    }
    if (!(await store.markRunning(runId))) return;

    const records: CaseTrialRecord[] = [];
    const costs: (number | null)[] = [];
    for (const copy of run.cases) {
      for (let trial = 1; trial <= run.trials; trial++) {
        if (this.closing) return;
        const { result, record } = await this.caseTrial(reviewer, run.config, copy, trial);
        records.push(record);
        costs.push(result.cost_usd);
        if (!(await store.saveResult(runId, { ...result, case_id: copy.id }))) return;
      }
    }
    await store.finish(runId, this.finished(run, records, costs));
    const metrics = runMetrics(records);
    log.info(
      {
        runId,
        agentId: run.agent_id,
        status: runEnd(metrics).status,
        scored: metrics.case_trials_scored,
        errored: metrics.case_trials_errored,
      },
      'eval run finished',
    );
  }

  private finished(run: RunExecution, records: CaseTrialRecord[], costs: (number | null)[]): RunFinish {
    const metrics = runMetrics(records);
    const finishedAt = this.deps.clock.now();
    return {
      ...runEnd(metrics),
      metrics,
      ...runCost(costs),
      finished_at: finishedAt,
      duration_ms: Math.max(0, finishedAt.getTime() - run.started_at.getTime()),
    };
  }

  /** A failed run with no case metrics; `cost` is what its stored case-trials cost, none when it has no results (AC-31). */
  private failedWithoutResults(reason: string, startedAt: Date, cost: RunCost = runCost([])): RunFinish {
    const finishedAt = this.deps.clock.now();
    return {
      status: 'failed',
      failure_reason: reason,
      metrics: NO_METRICS,
      ...cost,
      finished_at: finishedAt,
      duration_ms: Math.max(0, finishedAt.getTime() - startedAt.getTime()),
    };
  }

  /** A provider that cannot be resolved errors the trial with the reason, as it fails a run (AC-31). */
  private async trialOnce(config: RunConfig, subject: CaseUnderTrial): Promise<TrialResult> {
    let reviewer: CaseReviewer;
    try {
      reviewer = await this.deps.engine.prepare(config.provider);
    } catch (error) {
      const base = { case_id: subject.id, case_name: subject.name, trial: 1, duration_ms: 0 };
      return this.erroredResult(base, reasonOf(error));
    }
    return (await this.caseTrial(reviewer, config, subject, 1)).result;
  }

  /** An errored case-trial has no outcomes, no findings, no pass and no known cost (AC-32). */
  private erroredResult(
    base: Pick<TrialResult, 'case_id' | 'case_name' | 'trial' | 'duration_ms'>,
    reason: string,
  ): TrialResult {
    return {
      ...base,
      status: 'errored',
      error: reason,
      expectations: [],
      kept_findings: [],
      dropped_findings: [],
      pass: null,
      cost_usd: null,
    };
  }

  /** One case-trial: the engine within the limit, then the mechanical score (AC-32, AC-42). */
  private async caseTrial(
    reviewer: CaseReviewer,
    config: RunConfig,
    copy: CaseUnderTrial,
    trial: number,
  ): Promise<{ result: TrialResult; record: CaseTrialRecord }> {
    const begin = this.deps.clock.now().getTime();
    const attempt = await this.withinLimit((checkCancelled) =>
      reviewer.review({
        diff: copy.input_diff,
        pr_title: copy.pr_title,
        pr_description: copy.pr_description,
        system_prompt: config.system_prompt,
        skills: config.skills.map((skill) => skill.body),
        model: config.model,
        strategy: config.strategy,
        checkCancelled,
      }),
    );
    const duration_ms = Math.max(0, this.deps.clock.now().getTime() - begin);
    const base = { case_id: copy.id, case_name: copy.name, trial, duration_ms };
    if (attempt.kind === 'errored') {
      return { result: this.erroredResult(base, attempt.reason), record: { status: 'errored' } };
    }
    const { kept, dropped, cost_usd } = attempt.outcome;
    const score = scoreCaseTrial({
      expectations: copy.expectations,
      expect_no_findings: copy.expect_no_findings,
      kept,
      dropped: dropped.map(({ finding }) => finding),
    });
    const result: TrialResult = {
      ...base,
      status: 'scored',
      error: null,
      expectations: copy.expectations.map((expectation, index) => ({ ...expectation, outcome: score.outcomes[index]! })),
      kept_findings: kept,
      dropped_findings: dropped,
      pass: score.pass,
      cost_usd,
    };
    return { result, record: { status: 'scored', score } };
  }

  /**
   * AC-32: waits at most `CASE_TRIAL_TIMEOUT_MS`. Waiting stops at the
   * limit; the engine's `checkCancelled` then throws, so no further model
   * call starts. The abandoned call is tracked until it settles.
   */
  private async withinLimit(work: (checkCancelled: () => void) => Promise<CaseReviewOutcome>): Promise<Attempt> {
    let expired = false;
    const checkCancelled = () => {
      if (expired || this.closing) throw new CaseTrialStopped();
    };
    const settled: Promise<Attempt> = work(checkCancelled).then(
      (outcome) => ({ kind: 'done', outcome }),
      (error: unknown) => ({ kind: 'errored', reason: reasonOf(error) }),
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<Attempt>((resolve) => {
      timer = setTimeout(() => {
        expired = true;
        resolve({ kind: 'errored', reason: TIMED_OUT_REASON });
      }, CASE_TRIAL_TIMEOUT_MS);
    });
    try {
      const attempt = await Promise.race([settled, deadline]);
      if (expired) this.track(settled);
      return attempt;
    } finally {
      clearTimeout(timer);
    }
  }
}
