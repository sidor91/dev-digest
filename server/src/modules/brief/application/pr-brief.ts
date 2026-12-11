import type { BriefPromptFacts } from '../domain/facts.js';
import { isOutOfDate } from '../domain/freshness.js';
import { ABANDONED_CALL_GRACE_MS, BRIEF_MODEL_TIMEOUT_MS } from '../domain/limits.js';
import { checkBriefOutput } from '../domain/output-check.js';
import { briefInputs, type BriefFactAvailability } from './inputs.js';
import {
  BriefGenerationError,
  type BriefBlastSnapshot,
  type BriefDocumentRead,
  type BriefFactReader,
  type BriefFactScope,
  type BriefFailure,
  type BriefFinding,
  type BriefIntentFact,
  type BriefLinkedIssue,
  type BriefLog,
  type BriefPull,
  type BriefPullFact,
  type BriefStore,
  type BuildBriefPrompt,
  type ClassifyBriefError,
  type ResolveBriefWriter,
  type StoredBrief,
} from './ports.js';

/**
 * PR Brief use cases: read the stored brief, and generate a new one.
 *
 * A generation runs inside its request, which waits for the result (spec,
 * Non-functional). It starts only from `generate`, called by the generate
 * route on a user's Generate, refresh, or retry (AC-15); nothing else in the
 * service starts one. Running generations live only in this service's memory
 * (plan D9): a server restart clears them, and the stored brief is unchanged.
 */

export interface BriefScope {
  workspaceId: string;
  prId: string;
}

export interface PrBriefDeps {
  store: BriefStore;
  facts: BriefFactReader;
  buildPrompt: BuildBriefPrompt;
  resolveWriter: ResolveBriefWriter;
  classifyError: ClassifyBriefError;
  log: BriefLog;
  now?: () => Date;
  /**
   * How long a pull request stays generating after its call was abandoned at
   * the deadline, at most. Defaults to the model deadline plus the grace.
   */
  abandonedCallLimitMs?: number;
}

/** The wire `PrBriefState`. */
export interface BriefState {
  brief: StoredBrief | null;
  out_of_date: boolean;
  generating: boolean;
}

export type GenerateBriefResult =
  | { kind: 'not_found' }
  | { kind: 'already_generating' }
  | { kind: 'failed'; failure: BriefFailure }
  | { kind: 'generated'; state: BriefState };

/** What one generation knows for its log line, filled in as it goes. */
interface CallRecord {
  model?: string;
  countedInputTokens?: number;
  /** Set once the model call has finished, so a later failure still logs what it cost (AC-17). */
  tokensIn?: number;
  tokensOut?: number;
  costUsd?: number | null;
}

export class PrBriefService {
  /** Generations in flight (or draining an abandoned call), by pull request id. */
  private readonly running = new Map<string, Promise<void>>();
  private readonly now: () => Date;
  private readonly abandonedCallLimitMs: number;

  constructor(private readonly deps: PrBriefDeps) {
    this.now = deps.now ?? (() => new Date());
    this.abandonedCallLimitMs = deps.abandonedCallLimitMs ?? BRIEF_MODEL_TIMEOUT_MS + ABANDONED_CALL_GRACE_MS;
  }

  /**
   * The stored brief, whether it is out of date, and whether a generation
   * runs. Reads the database only: no model call, no fact reader, no
   * external call (AC-12, spec Non-functional).
   */
  async readBrief(scope: BriefScope): Promise<BriefState | undefined> {
    const pull = await this.deps.store.findPull(scope.workspaceId, scope.prId);
    if (!pull) return undefined;
    // Taken before the row is read: "not generating" then means any
    // generation has already stored its brief (server INSIGHTS 2026-12-08).
    const generating = this.running.has(pull.id);
    const brief = await this.deps.store.read(pull.id);
    return { brief, out_of_date: brief !== null && isOutOfDate(pull.headSha, brief.head_sha), generating };
  }

  /**
   * Generates and stores a brief for the pull request's current head with
   * exactly one model call (AC-16). An unknown pull request is `not_found`
   * (AC-22); a running generation answers `already_generating` with no call
   * (AC-18); a failure keeps the stored brief (AC-20, AC-21).
   */
  async generate(scope: BriefScope): Promise<GenerateBriefResult> {
    const pull = await this.deps.store.findPull(scope.workspaceId, scope.prId);
    if (!pull) return { kind: 'not_found' };
    // The check and the set run without an await between them.
    if (this.running.has(pull.id)) return { kind: 'already_generating' };
    let release!: () => void;
    this.running.set(
      pull.id,
      new Promise<void>((resolve) => {
        release = () => {
          this.running.delete(pull.id);
          resolve();
        };
      }),
    );

    const started = Date.now();
    const record: CallRecord = {};
    let draining = false;
    try {
      return await this.run(scope.workspaceId, pull, record, started);
    } catch (error) {
      const failure = this.deps.classifyError(error);
      const abandoned = error instanceof BriefGenerationError ? error.settled : undefined;
      // A finished call that was then rejected (invalid output) carries its usage on the error.
      const usage = error instanceof BriefGenerationError ? error.usage : undefined;
      const tokensIn = record.tokensIn ?? usage?.tokensIn;
      const tokensOut = record.tokensOut ?? usage?.tokensOut;
      const costUsd = record.costUsd !== undefined ? record.costUsd : usage?.costUsd;
      this.deps.log.warn(
        {
          prId: pull.id,
          code: failure.code,
          model: record.model,
          counted_input_tokens: record.countedInputTokens,
          tokens_in: tokensIn,
          tokens_out: tokensOut,
          cost_usd: costUsd,
          draining: abandoned !== undefined,
          ...errorFields(error),
          durationMs: Date.now() - started,
        },
        'pr brief generation failed',
      );
      if (abandoned) {
        // The abandoned call may still run and be billed: the pull request
        // stays generating until it settles or the limit passes (plan D9),
        // while this request answers at once.
        draining = true;
        void settledWithin(abandoned, this.abandonedCallLimitMs).finally(release);
      }
      return { kind: 'failed', failure };
    } finally {
      if (!draining) release();
    }
  }

  /** Resolves once every generation in flight, and every abandoned call it waits for, has finished. */
  async idle(): Promise<void> {
    while (this.running.size > 0) await Promise.all([...this.running.values()]);
  }

  private async run(
    workspaceId: string,
    pull: BriefPull,
    record: CallRecord,
    started: number,
  ): Promise<GenerateBriefResult> {
    // Resolved first: a missing API key fails before any fact read or call (AC-20).
    const writer = await this.deps.resolveWriter(workspaceId);
    record.model = writer.model;

    const scope: BriefFactScope = { workspaceId, pull };
    const pullFact = await this.deps.facts.pull(scope);
    if (!pullFact) return { kind: 'not_found' };
    const [intent, blast, linkedIssue, findings, documents] = await Promise.all([
      this.deps.facts.intent(scope).catch((): BriefIntentFact => ({ status: 'unavailable' })),
      this.deps.facts.blast(scope).catch(() => undefined),
      pullFact.linkedIssueNumber === null
        ? Promise.resolve('none' as const)
        : this.deps.facts.linkedIssue(scope, pullFact.linkedIssueNumber).catch(() => null),
      this.deps.facts.latestFindings(scope).catch(() => 'unavailable' as const),
      this.deps.facts.documents(scope).catch(() => 'unavailable' as const),
    ]);
    const facts = assembleFacts({ pullFact, intent, blast, linkedIssue, findings, documents });

    const prompt = await this.deps.buildPrompt(facts.prompt);
    record.countedInputTokens = prompt.countedTokens;
    const draft = await writer.write(prompt.messages);
    record.tokensIn = draft.tokensIn;
    record.tokensOut = draft.tokensOut;
    record.costUsd = draft.costUsd;

    const checked = checkBriefOutput(draft.data, {
      changedFiles: pullFact.matchingDiff ? pullFact.changedFiles : [],
      listedChangedFiles: prompt.listedChangedFiles,
      listedCallerFiles: prompt.listedCallerFiles,
      findings: (facts.prompt.findings ?? []).filter((finding) => finding.line >= 1),
    });
    const inputs = briefInputs(facts.availability, prompt);
    const sent = new Set(prompt.included.map((part) => part.input));
    const intentSent = facts.prompt.intent !== null && sent.has('intent');
    const brief: StoredBrief = {
      summary: draft.data.summary,
      risks: { risks: checked.risks },
      review_focus: checked.review_focus,
      intent: intentSent
        ? {
            intent: facts.prompt.intent!.intent,
            in_scope: [...facts.prompt.intent!.in_scope],
            out_of_scope: [...facts.prompt.intent!.out_of_scope],
          }
        : null,
      blast: blast !== undefined && sent.has('blast_radius') ? blast : null,
      history: { history: [] },
      inputs,
      // The head the generation started from; a later commit makes it out of date.
      head_sha: pull.headSha,
      generated_at: this.now().toISOString(),
      model: draft.model,
      tokens_in: draft.tokensIn,
      tokens_out: draft.tokensOut,
      cost_usd: draft.costUsd,
    };

    const written = await this.deps.store.replace(pull.id, brief);
    const callFields = {
      prId: pull.id,
      model: brief.model,
      counted_input_tokens: prompt.countedTokens,
      tokens_in: brief.tokens_in,
      tokens_out: brief.tokens_out,
      cost_usd: brief.cost_usd,
      inputs_used: inputs.used.map(({ input }) => input),
      inputs_missing: inputs.missing.map(({ input, reason }) => `${input}:${reason}`),
      durationMs: Date.now() - started,
    };
    if (!written) {
      this.deps.log.info(callFields, 'pr brief discarded: pull request removed');
      return { kind: 'not_found' };
    }
    this.deps.log.info(callFields, 'pr brief generated');

    const current = await this.deps.store.findPull(workspaceId, pull.id);
    if (!current) return { kind: 'not_found' };
    return {
      kind: 'generated',
      state: { brief, out_of_date: isOutOfDate(current.headSha, brief.head_sha), generating: false },
    };
  }
}

/** The prompt facts and what each reader supplied (plan D8). */
function assembleFacts(read: {
  pullFact: BriefPullFact;
  intent: BriefIntentFact;
  blast: BriefBlastSnapshot | undefined;
  linkedIssue: BriefLinkedIssue | null | 'none';
  findings: BriefFinding[] | null | 'unavailable';
  documents: BriefDocumentRead[] | 'unavailable';
}): { prompt: BriefPromptFacts; availability: BriefFactAvailability } {
  const { pullFact, intent, blast, linkedIssue, findings, documents } = read;
  const intentGiven = intent.status === 'ready' && intent.intent.intent.trim() !== '';
  const diffStats = !pullFact.matchingDiff ? 'unavailable' : pullFact.changedFiles.length === 0 ? 'none' : 'given';

  const attached =
    documents === 'unavailable' ? documents : uniqueByPath(documents).sort((a, b) => compare(a.path, b.path));
  const degradedReason = blast?.degraded ? (blast.reason ?? null) : null;

  const prompt: BriefPromptFacts = {
    intent: intentGiven && intent.status === 'ready' ? intent.intent : null,
    changedFiles: diffStats === 'given' ? pullFact.changedFiles : null,
    blast:
      blast === undefined
        ? null
        : {
            summary: blast.summary,
            callerFiles: blast.downstream.flatMap((impact) => impact.callers.map((caller) => caller.file)),
            degradedReason,
          },
    description: { title: pullFact.title, body: pullFact.body ?? '' },
    linkedIssue: linkedIssue === 'none' ? null : linkedIssue,
    findings: findings === 'unavailable' ? null : findings,
    documents:
      attached === 'unavailable'
        ? []
        : attached.flatMap((doc) => (doc.text === null ? [] : [{ path: doc.path, text: doc.text }])),
  };
  const availability: BriefFactAvailability = {
    intent: intentGiven ? 'given' : intent.status === 'unavailable' ? 'unavailable' : 'not_generated',
    diffStats,
    blast: blast === undefined ? { status: 'unavailable' } : { status: 'given', degradedReason },
    linkedIssue: linkedIssue === 'none' ? 'none' : linkedIssue === null ? 'unavailable' : 'given',
    findings: findings === 'unavailable' ? 'unavailable' : findings === null ? 'none' : 'given',
    documents:
      attached === 'unavailable' ? attached : attached.map((doc) => ({ path: doc.path, read: doc.text !== null })),
  };
  return { prompt, availability };
}

function uniqueByPath(documents: readonly BriefDocumentRead[]): BriefDocumentRead[] {
  const seen = new Set<string>();
  return documents.filter((doc) => !seen.has(doc.path) && seen.add(doc.path) !== undefined);
}

/** Code unit order, the order of the document blocks in the prompt. */
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Waits for an abandoned call to settle, at most `ms`. */
async function settledWithin(settled: Promise<void>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  try {
    await Promise.race([settled, limit]);
  } finally {
    clearTimeout(timer);
  }
}

/** Characters of a provider error message kept in the server log (plan D10). */
const LOGGED_CAUSE_CHARS = 300;

/** The error's name and its cut cause, for the server log only. */
function errorFields(error: unknown): Record<string, unknown> {
  const name = error instanceof Error ? error.name : typeof error;
  const cause = error instanceof Error ? ((error as { cause?: unknown }).cause ?? error) : undefined;
  return {
    error: name,
    cause: cause instanceof Error ? cause.name : undefined,
    causeMessage: cause instanceof Error ? cause.message.slice(0, LOGGED_CAUSE_CHARS) : undefined,
  };
}
