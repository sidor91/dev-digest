import type { DraftFinding, PullDiff } from '../domain/case-draft.js';
import type { CaseExpectation, ParsedDiff } from '../domain/case-rules.js';
import type { AssignedDatasetVersion, DatasetVersion } from '../domain/dataset-version.js';
import type { RunCost } from '../domain/run-outcome.js';
import type { ExpectationOutcome, RunMetrics } from '../domain/scoring.js';

/** The editable content of an eval case: what a save sends (`EvalCaseInput` without its source). */
export interface EvalCaseContent {
  name: string;
  input_diff: string;
  pr_title: string;
  pr_description: string;
  expectations: CaseExpectation[];
  expect_no_findings: boolean;
  notes: string | null;
}

/** A saved eval case. */
export interface StoredEvalCase extends EvalCaseContent {
  id: string;
  agent_id: string;
  source_finding_id: string | null;
  source_pr_id: string | null;
  created_at: Date;
  updated_at: Date;
}

/** The finding and pull request a case was made from (AC-5). */
export interface CaseSource {
  finding_id: string;
  pr_id: string;
}

/** `not_found`: the agent (insert) or the case (update) is not in the workspace. */
export type CaseWriteResult =
  | { kind: 'saved'; case: StoredEvalCase }
  | { kind: 'name_taken' }
  | { kind: 'not_found' };

/** Workspace-scoped storage of eval cases. Names are unique per agent without letter case (AC-15). */
export interface EvalCaseStore {
  /** The agent's cases, oldest first. */
  list(workspaceId: string, agentId: string): Promise<StoredEvalCase[]>;
  find(workspaceId: string, caseId: string): Promise<StoredEvalCase | undefined>;
  /** Stores the case with its source finding and pull request, or with none. */
  insert(
    workspaceId: string,
    agentId: string,
    content: EvalCaseContent,
    source: CaseSource | null,
  ): Promise<CaseWriteResult>;
  /** The workspace's cases made from the finding, oldest first (AC-9). */
  listFromFinding(workspaceId: string, findingId: string): Promise<{ id: string; name: string }[]>;
  update(workspaceId: string, caseId: string, content: EvalCaseContent): Promise<CaseWriteResult>;
  /** False when no such case is in the workspace. */
  remove(workspaceId: string, caseId: string): Promise<boolean>;
}

/** Reads the agents module: whether an agent exists in a workspace. */
export interface EvalAgentReader {
  exists(workspaceId: string, agentId: string): Promise<boolean>;
}

/** Parses a raw unified diff; never throws. */
export type DiffParser = (raw: string) => ParsedDiff;

/** A finding of the workspace, with its pull request and the agent of its review. */
export interface SourceFinding extends DraftFinding {
  id: string;
  pr_id: string;
  /** The review's agent; null when the review has none. It may name a deleted agent (no FK). */
  agent_id: string | null;
}

/** A pull request's title, description and current diff. */
export interface SourcePull {
  title: string;
  description: string;
  diff: PullDiff;
}

/** Reads the reviews and pulls data a case draft is made from (spec, Case from a finding). */
export interface EvalFindingSource {
  /** Undefined when the finding is not in the workspace or the id is not a finding id. */
  find(workspaceId: string, findingId: string): Promise<SourceFinding | undefined>;
  /** Undefined when the pull request is not in the workspace. Never throws for a diff that cannot be loaded. */
  pull(workspaceId: string, prId: string): Promise<SourcePull | undefined>;
}

// ---- Runs (T9) ----

export type RunProvider = 'openai' | 'anthropic' | 'openrouter';
export type RunStrategy = 'single-pass' | 'map-reduce' | 'auto';

/** An enabled linked skill with a non-empty body, as a run copies it (AC-23). */
export interface RunSkill {
  id: string;
  name: string;
  version: number;
  body: string;
}

/** The agent configuration a run copies at its start; `skills` are in link order (AC-23). */
export interface RunConfig {
  agent_version: number;
  provider: RunProvider;
  model: string;
  system_prompt: string;
  strategy: RunStrategy;
  skills: RunSkill[];
}

/** A case as a run copies it: every stored field, with the saved id (AC-23, AC-50). */
export interface RunCase extends EvalCaseContent {
  id: string;
  source_finding_id: string | null;
  source_pr_id: string | null;
  created_at: string;
  updated_at: string;
}

/** The live agent data a run start reads, inside the store's start transaction. */
export interface LiveRunInputs {
  config: RunConfig;
  cases: RunCase[];
  /** The `{ fingerprint, number }` pairs the agent has run before (AC-45). */
  known_datasets: DatasetVersion[];
}

/** What a run start copies into the run (AC-23, AC-45); the store persists exactly this. */
export interface FrozenRun {
  config: RunConfig;
  cases: RunCase[];
  dataset: AssignedDatasetVersion;
  scoring_rule_version: string;
  trials: number;
  started_at: Date;
}

/** The start's decision over the live inputs: a run to store, or no cases (AC-28). */
export type FreezeDecision = { kind: 'frozen'; run: FrozenRun } | { kind: 'no_cases' };

export type RunStatus = 'queued' | 'running' | 'succeeded' | 'failed';

/** A stored run without its results; `config` keeps the skill texts. */
export interface StoredRun {
  id: string;
  agent_id: string;
  agent_name: string;
  status: RunStatus;
  failure_reason: string | null;
  trials: number;
  dataset: DatasetVersion;
  case_count: number;
  scoring_rule_version: string;
  config: RunConfig;
  metrics: RunMetrics;
  progress: { done: number; total: number };
  cost_usd: number | null;
  cost_partial: boolean;
  started_at: Date;
  finished_at: Date | null;
  duration_ms: number | null;
}

/** A finding as the engine reports it; only its place is read here, the rest is stored as is. */
export interface EngineFinding {
  file: string;
  start_line: number;
  end_line: number;
}

/** One case-trial's stored result (AC-44); errored case-trials have no outcomes and no findings. */
export interface CaseTrialResult {
  case_id: string;
  case_name: string;
  trial: number;
  status: 'scored' | 'errored';
  error: string | null;
  expectations: (CaseExpectation & { outcome: ExpectationOutcome })[];
  kept_findings: EngineFinding[];
  dropped_findings: { finding: EngineFinding; reason: string }[];
  pass: boolean | null;
  cost_usd: number | null;
  duration_ms: number;
}

/** A stored case-trial result as a run read shows it, with whether its case was deleted since (AC-19). */
export interface StoredCaseTrialResult extends CaseTrialResult {
  case_deleted: boolean;
}

export interface StoredRunDetail extends StoredRun {
  results: StoredCaseTrialResult[];
}

/** What the executor needs from a run: its copies only (AC-24). */
export interface RunExecution {
  id: string;
  agent_id: string;
  trials: number;
  config: RunConfig;
  cases: RunCase[];
  started_at: Date;
}

/** The end state of a run (AC-31, AC-33, AC-43, AC-44). */
export interface RunFinish {
  status: 'succeeded' | 'failed';
  failure_reason: string | null;
  metrics: RunMetrics;
  cost_usd: number | null;
  cost_partial: boolean;
  finished_at: Date;
  duration_ms: number;
}

export type StartRunWrite =
  | { kind: 'started'; run: StoredRun }
  | { kind: 'not_found' }
  | { kind: 'no_cases' }
  | { kind: 'run_active' };

/** Workspace-scoped storage of eval runs and their case-trial results. */
export interface EvalRunStore {
  /**
   * Atomic start (AC-23, AC-29, AC-45): locks the agent, reads its live
   * configuration, cases and dataset numbers, lets `freeze` decide, and
   * stores the frozen run `queued` with its dataset number. `run_active` when
   * the agent already has a queued or running run.
   */
  start(
    workspaceId: string,
    agentId: string,
    freeze: (live: LiveRunInputs) => FreezeDecision,
  ): Promise<StartRunWrite>;
  /** The run's copies, or undefined when the run is gone (agent deleted). */
  loadExecution(runId: string): Promise<RunExecution | undefined>;
  /** `queued` → `running`; false when the run is gone or no longer queued. */
  markRunning(runId: string): Promise<boolean>;
  /** Stores one case-trial and counts it in the progress; false when the run is gone or no longer running. */
  saveResult(runId: string, result: CaseTrialResult): Promise<boolean>;
  /** Ends a queued or running run; a run that is gone or already ended is left alone. */
  finish(runId: string, finish: RunFinish): Promise<void>;
  /**
   * The cost of the case-trials already stored for the run (AC-43), partial
   * when one has no cost or the run did not store them all; undefined when
   * the run is gone.
   */
  storedRunCost(runId: string): Promise<RunCost | undefined>;
  /**
   * Ends every queued or running run as failed with the reason (AC-34) and
   * the cost of its stored case-trials (AC-43); returns how many.
   */
  failActive(reason: string, at: Date): Promise<number>;
  /** The run with its results, or undefined when it is not in the workspace. */
  get(workspaceId: string, runId: string): Promise<StoredRunDetail | undefined>;
}

/** What one case-trial gives the model (AC-26): nothing else reaches the engine. */
export interface CaseReviewRequest {
  diff: string;
  pr_title: string;
  pr_description: string;
  system_prompt: string;
  skills: string[];
  model: string;
  strategy: RunStrategy;
  /** Throws to stop the engine before its next model call (AC-32). */
  checkCancelled: () => void;
}

export interface CaseReviewOutcome {
  kept: EngineFinding[];
  dropped: { finding: EngineFinding; reason: string }[];
  /** Null when the cost of a model call is unknown. */
  cost_usd: number | null;
}

/** The review engine for one provider. */
export interface CaseReviewer {
  review(request: CaseReviewRequest): Promise<CaseReviewOutcome>;
}

/** The review engine behind its port; `prepare` throws when the provider cannot be resolved (AC-31). */
export interface ReviewEnginePort {
  prepare(provider: RunProvider): Promise<CaseReviewer>;
}

export interface Clock {
  now(): Date;
}
