import type { Container } from '../../platform/container.js';
import type { ProjectContextTrace, PromptAssembly, Provider, Review, RunTrace, UnifiedDiff } from '@devdigest/shared';
import { reviewPullRequest, countBlockers, type ReviewOutcome } from '@devdigest/reviewer-core';
import { projectContextSegments } from '@devdigest/reviewer-core/prompt.js';
import { RunLogger } from '../../platform/run-logger.js';
import * as schema from '../../db/schema.js';
import type { AgentRow } from '../../db/rows.js';
import type { ReviewRepository, FindingRow, PullRow, ReviewRow } from './repository.js';
import { REVIEW_STRATEGY, RUN_CONCURRENCY } from './constants.js';
import { taskLine } from './helpers.js';
import { loadDiff } from './diff-loader.js';
import type { RunSkill, RunSkillSnapshot } from './application/run-skill.js';
import type { IntentLaunch, PreparedIntent, QueuedReviewRun, RefreshPullDetail } from './application/intent-launch.js';
import { runWithLimit } from './application/run-limit.js';
import { unavailableIntent, type IntentTraceData, type ModelCall } from './domain/intent.js';
import { createPromptAssemblyReporter, promptLogModel, type WriteVerbosePromptLog } from './application/prompt-logging.js';
import type { ReadProjectDocuments } from './application/project-context.js';
import { selectWithinLimit, type ProjectContextSelection, type RunContextAttachment } from './domain/project-context.js';
import { CANCELLED_BY_USER, FAILED_TO_LOAD_DIFF, REVIEW_FAILED, failureReason } from './domain/failure-reason.js';
import { removedFindings, type RemovedFinding } from './domain/removed-findings.js';

/** Thrown by a run when the user cancels it mid-flight (before its next model call). */
export class RunCancelledError extends Error {
  constructor() {
    super('Run cancelled');
    this.name = 'RunCancelledError';
  }
}

/** Minimal structured logger (pino-compatible: (obj, msg)) for runtime logs. */
export type Logger = {
  info: (obj: unknown, msg?: string) => void;
  warn: (obj: unknown, msg?: string) => void;
  error: (obj: unknown, msg?: string) => void;
  debug: (obj: unknown, msg?: string) => void;
};

// A reduced "Review per file" — same schema as Review (the model returns a small
// Review per file; we merge findings + take the worst verdict / mean score).
export type RunOutcome = {
  review: ReviewRow;
  findings: FindingRow[];
  grounding: string;
  raw: Review;
};

type RunUsage = Pick<ReviewOutcome, 'tokensIn' | 'tokensOut' | 'costUsd' | 'costSource'>;

export interface ReviewJob {
  agent: AgentRow;
  runId: string;
  /** `running` when the run got a slot at launch; `queued` runs claim one when it frees. */
  status: QueuedReviewRun['status'];
  skills: RunSkillSnapshot[];
  skillsUsed: RunSkill[];
  /** Launch snapshot of the agent's project context documents, in combined order. */
  contextAttachments: RunContextAttachment[];
}

/** How runs read attached project context documents. */
export interface RunProjectContext {
  /** A new reader per launch batch, so head resolution and the PR head fetch happen at most once per PR. */
  createReader: () => ReadProjectDocuments;
  /** Per-run token limit for the included documents. */
  limitTokens: number;
}

/** The documents a run read: what it sends and what its trace records. */
interface RunDocuments {
  selection: ProjectContextSelection;
  /** The exact wrapped segment sent for each included document, by path. */
  segments: Map<string, string>;
}

/** Trace fields for a run that read attached documents; empty for a run without any. */
function projectContextTraceFields(
  documents: RunDocuments | undefined,
  limitTokens: number,
): { specs_read: string[]; project_context?: ProjectContextTrace } {
  if (!documents) return { specs_read: [] };
  const { selection, segments } = documents;
  return {
    specs_read: selection.included.map(({ path }) => path),
    project_context: {
      limit_tokens: limitTokens,
      total_tokens: selection.totalTokens,
      documents: selection.records.map((record) => ({
        ...record,
        text: record.status === 'read' ? segments.get(record.path) ?? null : null,
      })),
    },
  };
}

/**
 * Owns the background execution of queued agent runs (extracted from
 * ReviewService). Loads the diff + intent once, then reviews up to
 * RUN_CONCURRENCY agents at a time in request order, streaming events over the
 * runBus and persisting each review. Per-agent failures are isolated.
 */
export class ReviewRunExecutor {
  constructor(
    private container: Container,
    private repo: ReviewRepository,
    private agents: Container['agentsRepo'],
    private intent: Pick<IntentLaunch, 'load'>,
    private refreshPullDetail: RefreshPullDetail,
    private projectContext: RunProjectContext,
    private writeVerbosePromptLog?: WriteVerbosePromptLog,
  ) {}

  /**
   * Background execution of the queued agent runs (NOT awaited by the route).
   * Loads the diff + intent once, then reviews up to RUN_CONCURRENCY agents at
   * a time; a waiting run starts, in request order, as soon as one ends.
   * Per-agent failures are isolated.
   */
  async executeRuns(
    workspaceId: string,
    initialPull: PullRow,
    repo: typeof schema.repos.$inferSelect,
    attempt: number,
    jobs: ReviewJob[],
    logger?: Logger,
  ): Promise<void> {
    let pull = initialPull;
    // ONE logger fanned out over every queued run: shared pre-work (diff +
    // intent) is streamed into each target agent's Live Log and persisted into
    // each run's trace. Per-agent work below narrows it to a single run.
    const runLog = new RunLogger(
      this.container.runBus,
      jobs.map((j) => j.runId),
      logger,
      { prId: pull.id },
    );

    // Pre-work failure (e.g. diff load) fails EVERY queued run. The error was
    // already emitted via runLog (fanned out → in each run's buffer); here we
    // mark the rows failed and persist the buffered log so it survives a reload.
    const failAll = async (msg: string) => {
      for (const { runId, agent } of jobs) {
        await this.repo
          .finishUnsuccessfulRun(runId, {
            status: this.container.runBus.isCancelled(runId) ? 'cancelled' : 'failed',
            durationMs: 0,
            tokensIn: 0,
            tokensOut: 0,
            findingsCount: 0,
            grounding: '0/0 passed',
            error: msg,
          }, this.traceFromBuffer(runId, pull, agent, '0/0 passed'))
          .catch(() => undefined);
        this.endRun(runId);
      }
    };

    let diff: UnifiedDiff;
    let diffBaseSha: string | null;
    let commits: string[];
    try {
      const capture = async () => {
        const revision = await this.repo.loadPullRevision(workspaceId, pull.id);
        if (!revision) throw new Error('Pull request no longer exists');
        pull = revision.pull;
        return revision;
      };
      const captured = await runLog.step('Loading PR diff', async () => {
        const local = await capture();
        try {
          return { ...local, ...await loadDiff(this.container.git, pull, repo, local.files, local.matchingDiff) };
        } catch (error) {
          try {
            await this.refreshPullDetail({ workspaceId, prId: pull.id, number: pull.number, repo });
          } catch {
            throw error;
          }
          const latest = await capture();
          return { ...latest, ...await loadDiff(this.container.git, pull, repo, latest.files, latest.matchingDiff) };
        }
      }, { kind: 'tool', safeErrors: true });
      diff = captured.diff;
      diffBaseSha = captured.baseSha;
      commits = captured.commits;
    } catch (err) {
      runLog.error(FAILED_TO_LOAD_DIFF);
      await failAll(FAILED_TO_LOAD_DIFF);
      return;
    }
    runLog.info(`Diff ready — ${diff.files.length} changed file(s)`);
    let prepared: PreparedIntent;
    const start = Date.now();
    runLog.info('Checking saved PR Intent…');
    try {
      prepared = await this.intent.load({ workspaceId, prId: pull.id, attempt, repo, number: pull.number, pull, diff, diffBaseSha, commits });
    } catch {
      prepared = {
        snapshot: unavailableIntent(),
        trace: {
          status: 'unavailable', cache_hit: false, provider: null, model: null, duration_ms: Date.now() - start,
          tokens_in: 0, tokens_out: 0, cost_usd: null, cost_source: null, source_counts: {}, error: 'classifier',
        },
      };
    }
    const trace = prepared.trace;
    const loggedIntentModel = trace.model === null ? null : promptLogModel(trace.model);
    const loggedIntentCall = trace.model_call && { ...trace.model_call, model: promptLogModel(trace.model_call.model) };
    const cost = trace.cost_usd === null ? 'cost unavailable' : `$${trace.cost_usd.toFixed(6)}`;
    const status = trace.status === 'incomplete' ? 'incomplete sources' : trace.status;
    const sources = Object.entries(trace.source_counts).map(([kind, count]) => `${count} ${kind.replaceAll('_', ' ')}`).join(', ');
    const sourceFailures = Object.entries(trace.source_failures ?? {}).map(([kind, count]) => `${count} ${kind}`).join(', ');
    runLog.result([
      `Intent ${status}${trace.cache_hit ? ' (cached)' : ''}`,
      loggedIntentModel ? `${trace.provider}/${loggedIntentModel}` : 'model unavailable',
      `${trace.duration_ms} ms`, `${trace.tokens_in} in / ${trace.tokens_out} out`,
      cost, sources || 'no sources', ...(sourceFailures ? [`source failures: ${sourceFailures}`] : []),
      ...(trace.error ? [`${trace.error} error`] : []),
    ].join(' · '), { ...trace, model: loggedIntentModel, model_call: loggedIntentCall });

    // One reader for the batch: every agent of this launch shares the PR head
    // resolution and at most one fetch of the PR head.
    const readDocuments = this.projectContext.createReader();
    const waiting = jobs.filter(({ status }) => status === 'queued');
    waiting.forEach(({ runId, agent }, index) => {
      runLog.forRun(runId, { agent: agent.name }).info(`Waiting for a free slot (${index + 1} of ${waiting.length})`);
    });
    // The first RUN_CONCURRENCY jobs were created `running`; each later one
    // starts when a slot frees, in request order.
    await runWithLimit(jobs, RUN_CONCURRENCY, async (job) => {
      const { agent, runId } = job;
      if (!(await this.takeSlot(job))) {
        await this.finishWithoutReview(job, pull, prepared, runLog);
        return;
      }
      const agentStart = Date.now();
      const loggedModel = promptLogModel(agent.model);
      logger?.info(
        { runId, agent: agent.name, provider: agent.provider, model: loggedModel, prId: pull.id },
        `review: agent "${agent.name}" started (${agent.provider}/${loggedModel})`,
      );
      try {
        const outcome = await this.runOneAgent(workspaceId, pull, repo, diff, prepared, job, runLog, readDocuments);
        logger?.info(
          {
            runId,
            agent: agent.name,
            findings: outcome.findings.length,
            grounding: outcome.grounding,
            durationMs: Date.now() - agentStart,
          },
          `review: agent "${agent.name}" done — ${outcome.findings.length} finding(s)`,
        );
      } catch (err) {
        // runOneAgent already persisted the failure/cancel (status + error +
        // trace) and completed the bus; here we only log at the run level.
        const cancelled = err instanceof RunCancelledError;
        logger?.[cancelled ? 'info' : 'error'](
          { runId, agent: agent.name, durationMs: Date.now() - agentStart },
          `review: agent "${agent.name}" ${cancelled ? 'cancelled' : 'failed'}`,
        );
      }
    });
  }

  /**
   * Whether a job may start its review now. A queued run moves to `running`
   * only if it is still queued, so a run cancelled or reaped while it waited
   * is skipped without a model call. A run created `running` is skipped when
   * its cancel arrived during the shared pre-work.
   */
  private async takeSlot(job: ReviewJob): Promise<boolean> {
    if (job.status === 'running') return !this.container.runBus.isCancelled(job.runId);
    try {
      return await this.repo.claimQueuedRun(job.runId);
    } catch {
      return false;
    }
  }

  /**
   * End a job that never started its review: record it `cancelled` when the
   * user cancelled it, else `failed`, and persist its log so far. A row that
   * is already terminal (for example reaped) keeps its state.
   */
  private async finishWithoutReview(
    job: ReviewJob,
    pull: PullRow,
    prepared: PreparedIntent,
    parentLog: RunLogger,
  ): Promise<void> {
    const { agent, runId, skillsUsed } = job;
    const cancelled = this.container.runBus.isCancelled(runId);
    const error = cancelled ? CANCELLED_BY_USER : REVIEW_FAILED;
    parentLog.forRun(runId, { agent: agent.name }).error(cancelled ? 'Run cancelled by user' : `Run failed: ${error}`);
    await this.repo
      .finishUnsuccessfulRun(runId, {
        status: cancelled ? 'cancelled' : 'failed',
        durationMs: 0,
        tokensIn: 0,
        tokensOut: 0,
        findingsCount: 0,
        grounding: '0/0 passed',
        error,
      }, this.traceFromBuffer(runId, pull, agent, '0/0 passed', { durationMs: 0, skillsUsed, intent: prepared.trace }))
      .catch(() => undefined);
    this.endRun(runId);
  }

  /** Close the run's live stream and drop its cancel flag after the terminal write. */
  private endRun(runId: string): void {
    this.container.runBus.complete(runId);
    this.container.runBus.forgetCancel(runId);
  }

  /** Execute a single agent's review against a PR, streaming progress. */
  private async runOneAgent(
    workspaceId: string,
    pull: PullRow,
    repo: typeof schema.repos.$inferSelect,
    diff: UnifiedDiff,
    prepared: PreparedIntent,
    job: ReviewJob,
    parentLog: RunLogger,
    readDocuments: ReadProjectDocuments,
  ): Promise<RunOutcome> {
    const { agent, runId, skills, skillsUsed, contextAttachments } = job;
    const start = Date.now();
    // Narrow the fanned-out pre-work logger to THIS run; the shared diff/intent
    // events are already in this run's buffer, so the persisted trace below
    // (built from the buffer) includes them too.
    const runLog = parentLog.forRun(runId, { agent: agent.name });

    runLog.info(`Starting review (${agent.provider}/${promptLogModel(agent.model)})`);
    const reportPrompt = createPromptAssemblyReporter('review', runId,
      (entry, message) => runLog.recordTool(entry, message), this.writeVerbosePromptLog);
    let usage: RunUsage | undefined;
    let sentPrompt: PromptAssembly | undefined;
    let documents: RunDocuments | undefined;
    // Set once the review returns, so a run that then fails or is cancelled
    // still saves what the engine removed.
    let removed: RemovedFinding[] | undefined;
    const modelCalls: ModelCall[] = [];
    // Called before each model call (each map chunk and each schema repair)
    // and once more after the review returns.
    const stopIfCancelled = () => {
      if (this.container.runBus.isCancelled(runId)) throw new RunCancelledError();
    };

    try {
      // Resolve the agent's LLM provider. (container.llm throws if the provider
      // key is missing — caught below and persisted as a failed run.)
      const llm = await runLog.step(
        `Resolving ${agent.provider} provider`,
        () => this.container.llm(agent.provider as Provider),
        { kind: 'tool', safeErrors: true },
      );

      // Per-agent repo-intel toggle (Agent editor). When an agent opts out we
      // skip all enrichment entirely so its prompt is identical to the
      // repo-intel-off baseline — independent of the global REPO_INTEL_ENABLED
      // flag, which still gates the facade internally.
      const repoIntelOn = agent.repoIntel !== false;
      if (!repoIntelOn) runLog.info('Repo intel disabled for this agent — skipping context enrichment');

      // T1.3 — callers-in-prompt. Best-effort: when repo-intel is off the facade
      // returns []; we omit the section and behavior is identical to the
      // pre-T1.3 prompt (acceptance #10).
      const callersDigest = repoIntelOn
        ? await this.buildCallersDigest(pull.repoId, diff, runLog)
        : undefined;

      // T3 — repo skeleton + "changed files are top-5%" framing. Both best-
      // effort: when repo-intel is off / unindexed the facade degrades and the
      // prompt is identical to the pre-T3 shape.
      const repoMap = repoIntelOn ? await this.buildRepoMapDigest(pull.repoId, runLog) : undefined;
      const rankNote = repoIntelOn ? await this.buildRankNote(pull.repoId, diff, runLog) : '';

      const task = taskLine(pull) + rankNote;

      // Project context: read the launch snapshot's documents in the PR's
      // repository and keep those that fit the per-run limit. No model call.
      if (contextAttachments.length > 0) {
        documents = await this.readProjectContext(repo, pull, contextAttachments, readDocuments, runLog);
      }

      // ---- Engine: assemble → single-pass → grounding -----------------------
      // The pure review pipeline lives in @devdigest/reviewer-core (shared with
      // the CI runner). The service owns only I/O: repo-intel context resolution
      // above, and persistence + observability below.
      const outcome = await reviewPullRequest({
        systemPrompt: agent.systemPrompt,
        model: agent.model,
        diff,
        llm,
        skills: skills.map((skill) => skill.body),
        ...(documents?.selection.included.length ? { specs: documents.selection.included } : {}),
        // Per-agent review strategy (configured in the Agent editor); falls back
        // to the studio default. single-pass = whole diff in one call.
        strategy: agent.strategy ?? REVIEW_STRATEGY,
        // T1.3 — pass the callers digest only when we built one. assemblePrompt
        // omits the section when this is empty/undefined.
        ...(callersDigest ? { callers: callersDigest } : {}),
        // T3 — repo skeleton, same omit-when-empty contract.
        ...(repoMap ? { repoMap } : {}),
        // PR author's description/body — untrusted; assemblePrompt wraps +
        // truncates it. Omitted when the PR has no body.
        ...(pull.body ? { prDescription: pull.body } : {}),
        prIdentity: { title: pull.title, author: pull.author },
        ...(prepared.snapshot.status !== 'unavailable' ? {
          prIntent: {
            intent: prepared.snapshot.intent, in_scope: prepared.snapshot.in_scope,
            out_of_scope: prepared.snapshot.out_of_scope, confidence: prepared.snapshot.confidence,
            reason: prepared.snapshot.reason,
          },
        } : {}),
        task,
        sessionId: `${repo.owner}/${repo.name}#${pull.number}:${agent.name}`,
        onEvent: (e) => runLog.event(e.kind, /^Citation grounding: \d+\/\d+ passed$/.test(e.msg) ? e.msg : 'Review progress'),
        sourceIds: prepared.snapshot.sources.map(({ id }) => id),
        onModelCall: (call, sections) => {
          stopIfCancelled();
          const safeCall = { ...call, model: promptLogModel(call.model) };
          modelCalls.push(safeCall);
          if (sections) {
            reportPrompt(safeCall, sections);
          } else {
            runLog.tool(`Model retry: ${safeCall.model} · estimated ${safeCall.estimated_tokens} tokens`, safeCall);
          }
        },
        onPrompt: (assembly) => {
          // Every map chunk shares the same Skills block. Estimate it once and
          // retain the submitted assembly if the provider throws.
          if (sentPrompt) return;
          sentPrompt = assembly;
          if (!assembly.skills) return;

          const tokens = this.container.tokenizer.count(assembly.skills);
          sentPrompt = { ...assembly, skills_tokens: tokens };
          const skillCount = skillsUsed.length;
          const skillLabel = skillCount === 1 ? 'skill' : 'skills';
          const tokenLabel = tokens === 1 ? 'token' : 'tokens';
          runLog.info(`Loaded ${skillCount} ${skillLabel} (${tokens.toLocaleString('en-US')} ${tokenLabel})`);
        },
        checkCancelled: stopIfCancelled,
        // Keep the usage of each returned model call, so a run cancelled or
        // failed between calls still saves what it paid for.
        onUsage: (sofar) => { usage = sofar; },
      });
      const { tokensIn, tokensOut, costUsd, costSource, grounding } = outcome;
      usage = { tokensIn, tokensOut, costUsd, costSource };
      removed = removedFindings(outcome);
      stopIfCancelled();

      const keptFindings = outcome.review.findings;
      const durationMs = Date.now() - start;

      // Deterministic blocker count (severity ≥ the agent's gate) — the signal
      // the timeline colors on, NOT the model's self-reported verdict.
      const blockers = countBlockers(keptFindings, agent.ciFailOn);

      // ---- Observability: agent_runs + ONE run_traces document --------------
      const trace: RunTrace = {
        config: {
          agent: agent.name,
          version: String(agent.version),
          provider: agent.provider,
          model: agent.model,
          pr: pull.number,
          source: 'local',
          ...(outcome.assembly.skills ? { skills: skillsUsed } : {}),
        },
        stats: {
          duration_ms: durationMs,
          tokens_in: tokensIn,
          tokens_out: tokensOut,
          findings: keptFindings.length,
          grounding,
        },
        intent: prepared.trace,
        model_calls: modelCalls,
        prompt_assembly: {
          system: '', skills: outcome.assembly.skills ? '[included]' : null, memory: null,
          // The exact Project context block sent; every chunk carries the same one.
          specs: sentPrompt?.specs ?? null,
          callers: null, repo_map: null, pr_description: null, user: '',
          skills_tokens: sentPrompt?.skills_tokens,
        },
        tool_calls: outcome.chunks.map(() => ({
          tool: 'review_file',
          args: '',
          meta: outcome.mode,
          ms: Math.round(durationMs / Math.max(outcome.chunks.length, 1)),
        })),
        raw_output: '',
        memory_pulled: [],
        ...projectContextTraceFields(documents, this.projectContext.limitTokens),
        removed_findings: removed,
        // Persisted log = the run's FULL event buffer (incl. shared pre-work:
        // diff load + intent), not just events recorded inside this method.
        log: runLog.logFor(runId),
      };
      const persisted = await this.repo.finishSuccessfulRun(runId, {
        status: 'done',
        durationMs,
        ...usage,
        findingsCount: keptFindings.length,
        grounding,
        score: outcome.review.score,
        blockers,
        error: null,
      }, {
        review: {
          workspaceId,
          prId: pull.id,
          agentId: agent.id,
          kind: 'review',
          verdict: outcome.review.verdict,
          summary: outcome.review.summary,
          score: outcome.review.score,
          model: agent.model,
        },
        findings: keptFindings,
        reviewedSha: pull.headSha,
        trace,
      });
      if (!persisted) throw new RunCancelledError();

      runLog.result(`Persisted review ${persisted.review.id} with ${persisted.findings.length} finding(s)`);
      runLog.info('Run complete; trace persisted');
      this.endRun(runId);

      return { ...persisted, grounding, raw: outcome.review };
    } catch (err) {
      // Failure/cancel: persist status + a safe failure reason + the log-so-far
      // so the run (and WHY it failed) is visible on the UI after a reload. The
      // reason comes from a fixed list, never from the error's text (AC-72).
      const cancelled = err instanceof RunCancelledError || this.container.runBus.isCancelled(runId);
      const status = cancelled ? 'cancelled' : 'failed';
      const msg = cancelled ? CANCELLED_BY_USER : failureReason(err);
      runLog.error(cancelled ? 'Run cancelled by user' : `Run failed: ${msg}`);
      await this.repo
        .finishUnsuccessfulRun(runId, {
          status,
          durationMs: Date.now() - start,
          tokensIn: usage?.tokensIn ?? 0,
          tokensOut: usage?.tokensOut ?? 0,
          costUsd: usage?.costUsd,
          costSource: usage?.costSource,
          findingsCount: 0,
          grounding: '0/0 passed',
          error: msg,
        }, this.traceFromBuffer(runId, pull, agent, '0/0 passed', {
          durationMs: Date.now() - start,
          usage,
          sentPrompt,
          skillsUsed,
          intent: prepared.trace,
          modelCalls,
          documents,
          removed,
        }))
        .catch(() => undefined);
      this.endRun(runId);
      throw err;
    }
  }

  /**
   * Read the run's attached documents at the PR head (or the working copy),
   * apply the per-run limit, and log the outcome: one summary line and one
   * line per skipped document. The reader never throws.
   */
  private async readProjectContext(
    repo: typeof schema.repos.$inferSelect,
    pull: PullRow,
    attachments: RunContextAttachment[],
    readDocuments: ReadProjectDocuments,
    runLog: RunLogger,
  ): Promise<RunDocuments> {
    const reads = await readDocuments({
      repo: { owner: repo.owner, name: repo.name },
      pullNumber: pull.number,
      headSha: pull.headSha,
      paths: attachments.map(({ path }) => path),
    });
    const selection = selectWithinLimit(attachments, reads, this.projectContext.limitTokens);
    const wrapped = projectContextSegments(selection.included);
    const segments = new Map(selection.included.map(({ path }, index) => [path, wrapped[index]!]));
    runLog.info(`Project context: ${selection.included.length} document(s) included (${selection.totalTokens.toLocaleString('en-US')} tokens)`);
    for (const { path, status } of selection.records) {
      if (status !== 'read') runLog.info(`Project context: skipped ${path} (${status})`);
    }
    return { selection, segments };
  }

  /**
   * Build a compact "Callers of changed symbols" digest for the prompt.
   *
   * Returns `undefined` when nothing should be added (flag off, no callers
   * found, or repo-intel errors) — `reviewPullRequest` omits the section in
   * that case (acceptance #10: flag off → identical prompt).
   *
   * Compact format: one bullet per caller, grouped by file. Trimmed (limit 10
   * rows per `getCallerSignatures` call) so the section stays under ~600
   * tokens even on heavy PRs.
   */
  private async buildCallersDigest(
    repoId: string,
    diff: UnifiedDiff,
    runLog: RunLogger,
  ): Promise<string | undefined> {
    const changedFiles = diff.files.map((f) => f.path);
    if (changedFiles.length === 0) return undefined;
    let rows;
    try {
      rows = await this.container.repoIntel.getCallerSignatures(repoId, changedFiles, 10);
    } catch (err) {
      // Never let an enrichment break the run — surface only as a Live Log info.
      runLog.info('callers digest: repoIntel failed');
      return undefined;
    }
    if (rows.length === 0) return undefined;

    const byFile = new Map<string, string[]>();
    for (const r of rows) {
      const lines = byFile.get(r.file) ?? [];
      lines.push(`- \`${r.symbol}\` — ${r.signature}`);
      byFile.set(r.file, lines);
    }
    const out: string[] = [];
    for (const [file, lines] of byFile) {
      out.push(`### ${file}`);
      out.push(...lines);
    }
    runLog.info(`callers digest: ${rows.length} caller signature(s) attached`);
    return out.join('\n');
  }

  /**
   * T3 — fetch the cached repo skeleton for the prompt's `## Repo skeleton`
   * slot. Returns `undefined` when repo-intel is off / the repo isn't indexed
   * (the facade degrades), so the prompt stays identical to the pre-T3 shape.
   */
  private async buildRepoMapDigest(
    repoId: string,
    runLog: RunLogger,
  ): Promise<string | undefined> {
    try {
      const map = await this.container.repoIntel.getRepoMap(repoId);
      if (map.degraded || map.text.trim().length === 0) return undefined;
      runLog.info(`repo map: ${map.tokens} token(s) attached (cached=${map.cached})`);
      return map.text;
    } catch (err) {
      runLog.info('repo map: repoIntel failed');
      return undefined;
    }
  }

  /**
   * T3 — a one-line "N of M changed files are in the top 5% most-depended-on"
   * note appended to the task framing, so the model prioritises hot core files.
   * Empty string when repo-intel is off / no changed file is hot.
   */
  private async buildRankNote(
    repoId: string,
    diff: UnifiedDiff,
    runLog: RunLogger,
  ): Promise<string> {
    const changedFiles = diff.files.map((f) => f.path);
    if (changedFiles.length === 0) return '';
    try {
      const ranks = await this.container.repoIntel.getFileRank(repoId, changedFiles);
      if (ranks.length === 0) return '';
      const hot = ranks.filter((r) => r.percentile >= 95);
      if (hot.length === 0) return '';
      runLog.info(`file rank: ${hot.length}/${changedFiles.length} changed file(s) in top 5%`);
      return `\n\n${hot.length} of ${changedFiles.length} changed file(s) are in the top 5% most-depended-on (high blast risk) — prioritise their correctness.`;
    } catch {
      return '';
    }
  }

  /**
   * A minimal RunTrace whose `log` is the run's full SSE buffer — persisted on
   * failure/cancel (and pre-work failures) so the events (and WHY it failed)
   * survive a reload, not just the in-memory stream.
   */
  private traceFromBuffer(
    runId: string,
    pull: PullRow,
    agent: AgentRow,
    grounding: string,
    details?: {
      durationMs: number; usage?: RunUsage; sentPrompt?: PromptAssembly; skillsUsed: RunSkill[];
      intent: IntentTraceData; modelCalls?: ModelCall[]; documents?: RunDocuments;
      /** What the engine removed, once the review returned. */
      removed?: RemovedFinding[];
    },
  ): RunTrace {
    // Project context is recorded once the prompt carrying it was assembled.
    const sent = details?.sentPrompt ? details.documents : undefined;
    return {
      config: {
        agent: agent.name,
        version: String(agent.version),
        provider: agent.provider,
        model: agent.model,
        pr: pull.number,
        source: 'local',
        ...(details?.sentPrompt?.skills ? { skills: details.skillsUsed } : {}),
      },
      stats: {
        duration_ms: details?.durationMs ?? 0,
        tokens_in: details?.usage?.tokensIn ?? 0,
        tokens_out: details?.usage?.tokensOut ?? 0,
        findings: 0,
        grounding,
      },
      intent: details?.intent,
      model_calls: details?.modelCalls ?? [],
      prompt_assembly: {
        system: '', skills: details?.sentPrompt?.skills ? '[included]' : null, memory: null,
        specs: details?.sentPrompt?.specs ?? null, user: '',
      },
      tool_calls: [],
      raw_output: '',
      memory_pulled: [],
      ...projectContextTraceFields(sent, this.projectContext.limitTokens),
      ...(details?.removed ? { removed_findings: details.removed } : {}),
      log: this.container.runBus.buffer(runId).map((e) => ({ t: e.t, kind: e.kind, msg: e.msg })),
    };
  }
}
