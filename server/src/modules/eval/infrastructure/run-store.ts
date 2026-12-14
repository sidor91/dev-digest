import { and, asc, desc, eq, exists, getTableColumns, inArray, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { EvalCaseResult, EvalExpectation, EvalRunConfig } from '@devdigest/shared';
import type { Db } from '../../../db/client.js';
import { pgErrorOf, withoutQueryParameters } from '../../../db/pg-error.js';
import type { EvalCaseRow, EvalRunRow } from '../../../db/rows.js';
import { agentSkills, agents, evalCases, evalDatasetVersions, evalRunResults, evalRuns, skills } from '../../../db/schema.js';
import type {
  CaseTrialResult,
  EvalRunStore,
  FreezeDecision,
  LiveRunInputs,
  RunCase,
  RunConfig,
  RunExecution,
  RunFinish,
  StartRunWrite,
  StoredCaseTrialResult,
  StoredRun,
  StoredRunDetail,
} from '../application/ports.js';
import type {
  ComparisonSource,
  EvalReportReader,
  PromoteTarget,
  ReportAgent,
  ReportRun,
} from '../application/reports.js';
import type { CaseTrialOutcome } from '../domain/history.js';
import { failedRunCost, type RunCost } from '../domain/run-outcome.js';
import { readAgentRunConfig } from './agent-config-reader.js';

const UNIQUE_VIOLATION = '23505';
const FOREIGN_KEY_VIOLATION = '23503';
const ACTIVE_RUN_INDEX = 'eval_runs_one_active_per_agent_uq';
const ACTIVE = ['queued', 'running'] as const;

/** The stored configuration copy keeps each skill's text (AC-23). */
const StoredConfig = EvalRunConfig.extend({
  skills: z.array(z.object({ id: z.string(), name: z.string(), version: z.number().int(), body: z.string() })),
});
const StoredCases = z.array(
  z.object({
    id: z.string(),
    name: z.string(),
    input_diff: z.string(),
    pr_title: z.string(),
    pr_description: z.string(),
    expectations: z.array(EvalExpectation),
    expect_no_findings: z.boolean(),
    notes: z.string().nullable(),
    source_finding_id: z.string().nullable(),
    source_pr_id: z.string().nullable(),
    created_at: z.string(),
    updated_at: z.string(),
  }),
);
const StoredExpectations = z.array(EvalExpectation);
const ResultShape = EvalCaseResult.shape;
const StoredOutcomes = ResultShape.expectations;
const StoredKept = ResultShape.kept_findings;
const StoredDropped = ResultShape.dropped_findings;

/** Parses a JSON column; a plain error, not the ZodError, since a bad row is a storage fault, not a 422. */
function parsed<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new Error(`stored ${what} does not parse`);
  return result.data;
}

function toRunCase(row: EvalCaseRow): RunCase {
  return {
    id: row.id,
    name: row.name,
    input_diff: row.inputDiff,
    pr_title: row.prTitle,
    pr_description: row.prDescription,
    expectations: parsed(StoredExpectations, row.expectations, `eval case ${row.id} expectations`),
    expect_no_findings: row.expectNoFindings,
    notes: row.notes,
    source_finding_id: row.sourceFindingId,
    source_pr_id: row.sourcePrId,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

/** A run row without its case copies, which hold every case diff. */
type RunColumns = Omit<EvalRunRow, 'cases'>;

function toStoredRun(row: RunColumns, agentName: string): StoredRun {
  return { ...runFields(row, agentName), config: parsed(StoredConfig, row.config, `eval run ${row.id} config`) as RunConfig };
}

/** A run as reports read it: the configuration without the skill texts. */
function toReportRun(row: RunColumns, agentName: string): ReportRun {
  return { ...runFields(row, agentName), config: parsed(EvalRunConfig, row.config, `eval run ${row.id} config`) };
}

function runFields(row: RunColumns, agentName: string): Omit<StoredRun, 'config'> {
  return {
    id: row.id,
    agent_id: row.agentId,
    agent_name: agentName,
    status: row.status,
    failure_reason: row.failureReason,
    trials: row.trials,
    dataset: { number: row.datasetNumber, fingerprint: row.datasetFingerprint },
    case_count: row.caseCount,
    scoring_rule_version: row.scoringRuleVersion,
    metrics: {
      recall: row.recall,
      precision: row.precision,
      grounding_pass_rate: row.groundingPassRate,
      invalid_citations: row.invalidCitations,
      case_trials_passed: row.caseTrialsPassed,
      case_trials_scored: row.caseTrialsScored,
      case_trials_errored: row.caseTrialsErrored,
    },
    progress: { done: row.progressDone, total: row.progressTotal },
    cost_usd: row.costUsd,
    cost_partial: row.costPartial,
    started_at: row.startedAt,
    finished_at: row.finishedAt,
    duration_ms: row.durationMs,
  };
}

type ResultRow = typeof evalRunResults.$inferSelect;

function toStoredResult(row: ResultRow, caseDeleted: boolean): StoredCaseTrialResult {
  const what = `eval run result ${row.id}`;
  return {
    case_id: row.caseId,
    case_name: row.caseName,
    case_deleted: caseDeleted,
    trial: row.trial,
    status: row.status,
    error: row.error,
    expectations: parsed(StoredOutcomes, row.expectations, what),
    kept_findings: parsed(StoredKept, row.keptFindings, what),
    dropped_findings: parsed(StoredDropped, row.droppedFindings, what),
    pass: row.pass,
    cost_usd: row.costUsd,
    duration_ms: row.durationMs,
  };
}

export class DrizzleEvalRunStore implements EvalRunStore {
  constructor(private readonly db: Db) {}

  async start(
    workspaceId: string,
    agentId: string,
    freeze: (live: LiveRunInputs) => FreezeDecision,
  ): Promise<StartRunWrite> {
    try {
      return await this.db.transaction(async (tx): Promise<StartRunWrite> => {
        // The agent row lock orders concurrent starts, so dataset numbers are assigned one at a time (AC-45).
        const agent = await readAgentRunConfig(tx, workspaceId, agentId, true);
        if (!agent) return { kind: 'not_found' };
        const caseRows = await tx
          .select()
          .from(evalCases)
          .where(and(eq(evalCases.workspaceId, workspaceId), eq(evalCases.agentId, agentId)))
          .orderBy(asc(evalCases.createdAt), asc(evalCases.id));
        const known = await tx
          .select({ number: evalDatasetVersions.number, fingerprint: evalDatasetVersions.fingerprint })
          .from(evalDatasetVersions)
          .where(eq(evalDatasetVersions.agentId, agentId));
        const decision = freeze({ config: agent.config, cases: caseRows.map(toRunCase), known_datasets: known });
        if (decision.kind === 'no_cases') return { kind: 'no_cases' };
        const { run } = decision;
        if (run.dataset.is_new) {
          await tx.insert(evalDatasetVersions).values({ workspaceId, agentId, ...run.dataset.version });
        }
        const [row] = await tx
          .insert(evalRuns)
          .values({
            workspaceId,
            agentId,
            status: 'queued',
            trials: run.trials,
            datasetNumber: run.dataset.version.number,
            datasetFingerprint: run.dataset.version.fingerprint,
            caseCount: run.cases.length,
            scoringRuleVersion: run.scoring_rule_version,
            config: run.config,
            cases: run.cases,
            progressTotal: run.cases.length * run.trials,
            startedAt: run.started_at,
          })
          .returning();
        return { kind: 'started', run: toStoredRun(row!, agent.name) };
      });
    } catch (error) {
      const { code, constraint } = pgErrorOf(error);
      // AC-29: the partial unique index allows one queued or running run per agent.
      if (code === UNIQUE_VIOLATION && constraint === ACTIVE_RUN_INDEX) return { kind: 'run_active' };
      // The agent was deleted between the lock and the insert.
      if (code === FOREIGN_KEY_VIOLATION) return { kind: 'not_found' };
      throw withoutQueryParameters('Starting the eval run', error);
    }
  }

  async loadExecution(runId: string): Promise<RunExecution | undefined> {
    const [row] = await this.db
      .select({
        id: evalRuns.id,
        agentId: evalRuns.agentId,
        trials: evalRuns.trials,
        config: evalRuns.config,
        cases: evalRuns.cases,
        startedAt: evalRuns.startedAt,
      })
      .from(evalRuns)
      .where(eq(evalRuns.id, runId));
    if (!row) return undefined;
    return {
      id: row.id,
      agent_id: row.agentId,
      trials: row.trials,
      config: parsed(StoredConfig, row.config, `eval run ${row.id} config`) as RunConfig,
      cases: parsed(StoredCases, row.cases, `eval run ${row.id} cases`),
      started_at: row.startedAt,
    };
  }

  async markRunning(runId: string): Promise<boolean> {
    const rows = await this.db
      .update(evalRuns)
      .set({ status: 'running' })
      .where(and(eq(evalRuns.id, runId), eq(evalRuns.status, 'queued')))
      .returning({ id: evalRuns.id });
    return rows.length > 0;
  }

  /** Counts the case-trial in the progress and stores it in one transaction, only while the run is running. */
  async saveResult(runId: string, result: CaseTrialResult): Promise<boolean> {
    try {
      return await this.db.transaction(async (tx) => {
        const counted = await tx
          .update(evalRuns)
          .set({ progressDone: sql`${evalRuns.progressDone} + 1` })
          .where(and(eq(evalRuns.id, runId), eq(evalRuns.status, 'running')))
          .returning({ id: evalRuns.id });
        if (counted.length === 0) return false;
        await tx.insert(evalRunResults).values({
          runId,
          caseId: result.case_id,
          caseName: result.case_name,
          trial: result.trial,
          status: result.status,
          error: result.error,
          expectations: result.expectations,
          keptFindings: result.kept_findings,
          droppedFindings: result.dropped_findings,
          pass: result.pass,
          costUsd: result.cost_usd,
          durationMs: result.duration_ms,
        });
        return true;
      });
    } catch (error) {
      // The run was deleted with its agent.
      if (pgErrorOf(error).code === FOREIGN_KEY_VIOLATION) return false;
      throw withoutQueryParameters('Saving the eval case-trial result', error);
    }
  }

  async finish(runId: string, finish: RunFinish): Promise<void> {
    const { metrics } = finish;
    await this.db
      .update(evalRuns)
      .set({
        status: finish.status,
        failureReason: finish.failure_reason,
        recall: metrics.recall,
        precision: metrics.precision,
        groundingPassRate: metrics.grounding_pass_rate,
        invalidCitations: metrics.invalid_citations,
        caseTrialsPassed: metrics.case_trials_passed,
        caseTrialsScored: metrics.case_trials_scored,
        caseTrialsErrored: metrics.case_trials_errored,
        costUsd: finish.cost_usd,
        costPartial: finish.cost_partial,
        finishedAt: finish.finished_at,
        durationMs: finish.duration_ms,
      })
      .where(and(eq(evalRuns.id, runId), inArray(evalRuns.status, [...ACTIVE])));
  }

  async storedRunCost(runId: string): Promise<RunCost | undefined> {
    const [run] = await this.db
      .select({ expected: evalRuns.progressTotal })
      .from(evalRuns)
      .where(eq(evalRuns.id, runId));
    if (!run) return undefined;
    return failedRunCost(await this.storedCosts(this.db, runId), run.expected);
  }

  async failActive(reason: string, at: Date): Promise<number> {
    const finishedAt = at.toISOString();
    return this.db.transaction(async (tx) => {
      const active = await tx
        .select({ id: evalRuns.id, expected: evalRuns.progressTotal })
        .from(evalRuns)
        .where(inArray(evalRuns.status, [...ACTIVE]))
        .for('update');
      let failed = 0;
      for (const run of active) {
        const cost = failedRunCost(await this.storedCosts(tx, run.id), run.expected);
        const rows = await tx
          .update(evalRuns)
          .set({
            status: 'failed',
            failureReason: reason,
            costUsd: cost.cost_usd,
            costPartial: cost.cost_partial,
            finishedAt: at,
            durationMs: sql`greatest(0, round(extract(epoch from (${finishedAt}::timestamptz - ${evalRuns.startedAt})) * 1000))::int`,
          })
          .where(and(eq(evalRuns.id, run.id), inArray(evalRuns.status, [...ACTIVE])))
          .returning({ id: evalRuns.id });
        failed += rows.length;
      }
      return failed;
    });
  }

  /** The cost of each stored case-trial of the run; null when the case-trial has no known cost. */
  private async storedCosts(db: Pick<Db, 'select'>, runId: string): Promise<(number | null)[]> {
    const rows = await db.select({ cost: evalRunResults.costUsd }).from(evalRunResults).where(eq(evalRunResults.runId, runId));
    return rows.map((row) => row.cost);
  }

  async get(workspaceId: string, runId: string): Promise<StoredRunDetail | undefined> {
    const [found] = await this.db
      .select({ run: evalRuns, agentName: agents.name })
      .from(evalRuns)
      .innerJoin(agents, eq(agents.id, evalRuns.agentId))
      .where(and(eq(evalRuns.id, runId), eq(evalRuns.workspaceId, workspaceId)));
    if (!found) return undefined;
    const results = await this.db
      .select({ result: evalRunResults, liveCaseId: evalCases.id })
      .from(evalRunResults)
      .leftJoin(evalCases, eq(evalCases.id, evalRunResults.caseId))
      .where(eq(evalRunResults.runId, runId))
      .orderBy(asc(evalRunResults.createdAt), asc(evalRunResults.id));
    return {
      ...toStoredRun(found.run, found.agentName),
      // AC-19: a deleted case keeps its results, marked deleted.
      results: results.map(({ result, liveCaseId }) => toStoredResult(result, liveCaseId === null)),
    };
  }
}

const { cases: _cases, config: _config, ...runColumns } = getTableColumns(evalRuns);

/**
 * The configuration copy without the skill texts: reports list many runs and
 * show only each skill's id, name and version.
 */
const configWithoutSkillTexts = sql<unknown>`${evalRuns.config} || jsonb_build_object('skills', coalesce((
  select jsonb_agg(skill - 'body' order by position)
  from jsonb_array_elements(${evalRuns.config} -> 'skills') with ordinality as copied(skill, position)
), '[]'::jsonb))`;

/** The saved id and name of each case copy, in copy order, without the diffs. */
const caseCopies = sql<unknown>`coalesce((
  select jsonb_agg(jsonb_build_object('id', copy -> 'id', 'name', copy -> 'name') order by position)
  from jsonb_array_elements(${evalRuns.cases}) with ordinality as copied(copy, position)
), '[]'::jsonb)`;

const CaseCopies = z.array(z.object({ id: z.string(), name: z.string() }));

/**
 * Reads for run history, comparison and dashboards (T11). Every query is
 * scoped to the workspace; the case copies and skill texts of runs are not
 * read, except the case ids and names a comparison needs.
 */
export class DrizzleEvalReportReader implements EvalReportReader {
  constructor(private readonly db: Db) {}

  async agent(workspaceId: string, agentId: string): Promise<ReportAgent | undefined> {
    const [agent] = await this.db
      .select({ id: agents.id, name: agents.name, model: agents.model, enabled: agents.enabled })
      .from(agents)
      .where(and(eq(agents.id, agentId), eq(agents.workspaceId, workspaceId)));
    return agent;
  }

  dashboardAgents(workspaceId: string): Promise<ReportAgent[]> {
    const hasCase = this.db.select({ id: evalCases.id }).from(evalCases).where(eq(evalCases.agentId, agents.id));
    const hasRun = this.db.select({ id: evalRuns.id }).from(evalRuns).where(eq(evalRuns.agentId, agents.id));
    return this.db
      .select({ id: agents.id, name: agents.name, model: agents.model, enabled: agents.enabled })
      .from(agents)
      .where(and(eq(agents.workspaceId, workspaceId), or(exists(hasCase), exists(hasRun))))
      .orderBy(asc(agents.name), asc(agents.id));
  }

  async runs(workspaceId: string, agentIds?: readonly string[]): Promise<ReportRun[]> {
    if (agentIds?.length === 0) return [];
    const rows = await this.db
      .select({ run: { ...runColumns, config: configWithoutSkillTexts }, agentName: agents.name })
      .from(evalRuns)
      .innerJoin(agents, eq(agents.id, evalRuns.agentId))
      .where(
        and(
          eq(evalRuns.workspaceId, workspaceId),
          agentIds === undefined ? undefined : inArray(evalRuns.agentId, [...agentIds]),
        ),
      )
      .orderBy(desc(evalRuns.startedAt), desc(evalRuns.id));
    return rows.map(({ run, agentName }) => toReportRun(run, agentName));
  }

  async comparisonSource(workspaceId: string, runId: string): Promise<ComparisonSource | undefined> {
    const [found] = await this.db
      .select({ run: { ...runColumns, config: configWithoutSkillTexts }, agentName: agents.name, cases: caseCopies })
      .from(evalRuns)
      .innerJoin(agents, eq(agents.id, evalRuns.agentId))
      .where(and(eq(evalRuns.id, runId), eq(evalRuns.workspaceId, workspaceId)));
    if (!found) return undefined;
    const results = await this.db
      .select({ case_id: evalRunResults.caseId, pass: evalRunResults.pass })
      .from(evalRunResults)
      .where(eq(evalRunResults.runId, runId));
    return {
      run: toReportRun(found.run, found.agentName),
      cases: parsed(CaseCopies, found.cases, `eval run ${runId} cases`),
      results,
    };
  }

  async caseNames(workspaceId: string, caseIds: readonly string[]): Promise<Map<string, string>> {
    if (caseIds.length === 0) return new Map();
    const rows = await this.db
      .select({ id: evalCases.id, name: evalCases.name })
      .from(evalCases)
      .where(and(eq(evalCases.workspaceId, workspaceId), inArray(evalCases.id, [...caseIds])));
    return new Map(rows.map((row) => [row.id, row.name]));
  }

  async promoteTarget(workspaceId: string, agentId: string, skillIds: readonly string[]): Promise<PromoteTarget | undefined> {
    const [agent] = await this.db
      .select({
        provider: agents.provider,
        model: agents.model,
        system_prompt: agents.systemPrompt,
        strategy: agents.strategy,
      })
      .from(agents)
      .where(and(eq(agents.id, agentId), eq(agents.workspaceId, workspaceId)));
    if (!agent) return undefined;
    const [links, existing] = await Promise.all([
      this.db
        .select({ skill_id: agentSkills.skillId, enabled: agentSkills.enabled })
        .from(agentSkills)
        .where(eq(agentSkills.agentId, agentId))
        .orderBy(asc(agentSkills.order), asc(agentSkills.skillId)),
      skillIds.length === 0
        ? Promise.resolve([])
        : this.db
            .select({ id: skills.id })
            .from(skills)
            .where(and(eq(skills.workspaceId, workspaceId), inArray(skills.id, [...skillIds]))),
    ]);
    return { agent: { ...agent, links }, existing_skill_ids: new Set(existing.map((skill) => skill.id)) };
  }

  async latestFinishedTrials(workspaceId: string, agentId: string): Promise<CaseTrialOutcome[]> {
    const [latest] = await this.db
      .select({ id: evalRuns.id })
      .from(evalRuns)
      .where(
        and(eq(evalRuns.workspaceId, workspaceId), eq(evalRuns.agentId, agentId), eq(evalRuns.status, 'succeeded')),
      )
      .orderBy(desc(evalRuns.startedAt), desc(evalRuns.id))
      .limit(1);
    if (!latest) return [];
    return this.db
      .select({ case_id: evalRunResults.caseId, status: evalRunResults.status, pass: evalRunResults.pass })
      .from(evalRunResults)
      .where(eq(evalRunResults.runId, latest.id));
  }
}
