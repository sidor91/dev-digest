import type {
  Finding,
  LLMProvider,
  PromptAssembly,
  Review,
  RunCostSource,
  RunEventKind,
  UnifiedDiff,
} from '@devdigest/shared';
import { IntentReview as IntentReviewSchema, Review as ReviewSchema } from '@devdigest/shared';
import { assemblePrompt, type ProjectContextInput, type PromptParts } from '../prompt.js';
import type { PromptSection } from '../domain/prompt-metadata.js';
import { groundFindings, groundingSummary } from '../grounding.js';
import { reduceReviews, scoreFromFindings, sliceDiff } from './reduce.js';

/**
 * reviewPullRequest — the review engine entry point.
 *
 * given (diff + resolved agent inputs + injected LLM) → grounded Review.
 *
 * This is the pure core lifted out of the server's `ReviewService.runOneAgent`:
 * assemble prompt → single-pass OR map-reduce per file → reduce → SHARED
 * citation-grounding gate. It performs NO I/O beyond the injected LLM provider
 * (no DB, GitHub, fs, memory retrieval, intent, or persistence) — those stay in
 * the caller (server persists + streams SSE; runner posts + writes an artifact).
 *
 * Skill bodies / memory are RESOLVED strings and specs are RESOLVED documents
 * here: the caller turns AgentManifest skill slugs into bodies (DB in the
 * studio, fs in the runner) and reads each project context document.
 */

/** Default map-reduce threshold (matches the server's FILE_MAP_THRESHOLD_LINES). */
export const DEFAULT_MAP_THRESHOLD_LINES = 400;
/** Default structured-output reprompt retries (matches REVIEW_MAX_RETRIES). */
export const DEFAULT_REVIEW_MAX_RETRIES = 2;


export type ReviewStrategy = 'auto' | 'single-pass' | 'map-reduce';
export type ReviewMode = 'single-pass' | 'map-reduce';

/** Progress event emitted during a review (server → SSE bus, runner → log). */
export interface ReviewEvent {
  kind: RunEventKind;
  msg: string;
  data?: unknown;
}

export interface ReviewInput {
  /** Agent system prompt (trusted). */
  systemPrompt: string;
  /** Model id understood by the injected provider (e.g. 'deepseek/deepseek-v4-flash'). */
  model: string;
  /** The PR's unified diff (already parsed; hunks carry new-side line numbers). */
  diff: UnifiedDiff;
  /** Injected LLM provider (OpenRouter in CI, OpenAI/Anthropic in the studio). */
  llm: LLMProvider;
  /** 'auto' (default) picks single-pass unless the diff is large + multi-file. */
  strategy?: ReviewStrategy;
  /** Resolved skill bodies (NOT slugs). */
  skills?: string[];
  /** Curated memory items. */
  memory?: string[];
  /**
   * Project context documents in send order (untrusted; each is wrapped in
   * delimiters labelled with its path). Empty/undefined → section omitted.
   */
  specs?: ProjectContextInput[];
  /**
   * Optional callers-of-changed-symbols digest (T1.3). Untrusted; rendered
   * before the diff section. Empty/undefined → section omitted.
   */
  callers?: string;
  /**
   * Optional repo skeleton / map (T3). Untrusted; rendered before the project
   * context section. Empty/undefined → section omitted.
   */
  repoMap?: string;
  /** PR author's description/body (untrusted; truncated + delimiter-wrapped in
      the prompt). Empty/undefined → section omitted. */
  prDescription?: string;
  prIdentity?: PromptParts['prIdentity'];
  prIntent?: PromptParts['prIntent'];
  /** Task framing line, e.g. "Review PR #482 …". */
  task?: string;
  /** Override the structured-output retry budget. */
  maxRetries?: number;
  /** Override the map-reduce line threshold. */
  mapThresholdLines?: number;
  /**
   * OpenRouter session id — forwarded on every LLM call so all chunks of this
   * review group into one session in the OpenRouter dashboard.
   */
  sessionId?: string;
  /** Progress sink. */
  onEvent?: (e: ReviewEvent) => void;
  /** Observe the assembly immediately before the adapter receives the request. */
  onPrompt?: (assembly: PromptAssembly) => void;
  onModelCall?: (call: { model: string; estimated_tokens: number; blocks: string[]; source_ids: string[] }, sections?: readonly PromptSection[]) => void;
  sourceIds?: string[];
  /**
   * Cancellation checkpoint, called before each (expensive) chunk LLM call.
   * Supply a function that THROWS to abort mid-run (the caller owns the error
   * type, e.g. the server's RunCancelledError); the engine stays agnostic.
   */
  checkCancelled?: () => void;
  /**
   * Called after each completed model call with the run's usage so far, so a
   * caller that stops the run later (cancel, failure) can still record what
   * was paid for. A call that throws reports nothing.
   */
  onUsage?: (usage: ReviewUsage) => void;
}

/** Tokens and price of a review's completed model calls. */
export type ReviewUsage = Pick<ReviewOutcome, 'tokensIn' | 'tokensOut' | 'costUsd' | 'costSource'>;

/** A grounded finding the engine removed after grounding, with the filter that removed it. */
export interface FilteredFinding {
  finding: Finding;
  filter: 'out_of_scope' | 'repeated_critical';
  reason: string;
}

/** Fixed reason for a non-critical finding the PR Intent puts out of scope. */
const OUT_OF_SCOPE_REASON = "Outside the PR Intent's scope";

/**
 * True when `finding` is the same serious issue as the earlier critical
 * `existing`: same file and category, and either an exact repeat (anchor, title,
 * rationale) or the same issue id on overlapping lines with the same rationale.
 */
function repeatsCritical(existing: Finding, finding: Finding): boolean {
  if (existing.file !== finding.file || existing.category !== finding.category) return false;
  const sameAnchor = existing.start_line === finding.start_line && existing.end_line === finding.end_line;
  const sameTitle = existing.title.trim().toLowerCase() === finding.title.trim().toLowerCase();
  const sameRationale = existing.rationale.trim() === finding.rationale.trim();
  if (sameAnchor && sameTitle && sameRationale) return true;
  const issue = finding.issue_id?.trim().toLowerCase();
  const existingIssue = existing.issue_id?.trim().toLowerCase();
  const overlaps = existing.start_line <= finding.end_line && finding.start_line <= existing.end_line;
  return Boolean(issue && issue === existingIssue && overlaps && sameRationale);
}

export interface ReviewOutcome {
  /** The reduced, GROUNDED review (findings that survived the citation gate). */
  review: Review;
  /** Human-readable grounding summary, e.g. "3/4 passed". */
  grounding: string;
  /** Findings dropped by grounding, with reasons (for logs / "never go silent"). */
  dropped: { finding: Finding; reason: string }[];
  /**
   * Grounded findings removed by the out-of-scope and repeated-critical filters,
   * with the filter and a reason. Always filled by `reviewPullRequest`; a finding
   * dropped by grounding is in `dropped` only.
   */
  filtered?: FilteredFinding[];
  /** Which path ran. */
  mode: ReviewMode;
  /** Prompt assembly (for the run trace). Single-pass: the one call; map-reduce: the whole-diff assembly. */
  assembly: PromptAssembly;
  /** Per-chunk labels (for the run trace's tool_calls). */
  chunks: { label: string }[];
  tokensIn: number;
  tokensOut: number;
  costUsd: number | null;
  costSource: RunCostSource | null;
  /** Joined raw model outputs (for the run trace). */
  raw: string;
}

function selectMode(strategy: ReviewStrategy, diff: UnifiedDiff, threshold: number): ReviewMode {
  if (strategy === 'single-pass') return 'single-pass';
  if (strategy === 'map-reduce') return diff.files.length > 1 ? 'map-reduce' : 'single-pass';
  // auto: map-reduce only when the diff is both large AND multi-file (else 1 call).
  const totalLines = diff.files.reduce((n, f) => n + f.additions + f.deletions, 0);
  return totalLines > threshold && diff.files.length > 1 ? 'map-reduce' : 'single-pass';
}

export async function reviewPullRequest(input: ReviewInput): Promise<ReviewOutcome> {
  const threshold = input.mapThresholdLines ?? DEFAULT_MAP_THRESHOLD_LINES;
  const maxRetries = input.maxRetries ?? DEFAULT_REVIEW_MAX_RETRIES;
  const mode = selectMode(input.strategy ?? 'auto', input.diff, threshold);
  const emit = (kind: RunEventKind, msg: string, data?: unknown) =>
    input.onEvent?.({ kind, msg, data });

  const promptParts = {
    system: input.systemPrompt,
    skills: input.skills,
    memory: input.memory,
    specs: input.specs,
    callers: input.callers,
    repoMap: input.repoMap,
    prDescription: input.prDescription,
    prIdentity: input.prIdentity,
    prIntent: input.prIntent,
    task: input.task,
  };

  // Whole-diff assembly is the trace default; overwritten below for single-pass.
  let assembly: PromptAssembly = assemblePrompt({ ...promptParts, diff: input.diff.raw }).assembly;

  const rawSections = input.diff.raw.split(/(?=^diff --git )/m).filter((section) => section.trim());
  const chunks = mode === 'map-reduce'
    ? rawSections.length > 1
      ? rawSections.map((diffText, index) => ({ label: `file ${index + 1}`, diffText }))
      : input.diff.files.map((f) => ({ label: f.path, diffText: sliceDiff(input.diff, f.path) }))
    : [{ label: 'all files', diffText: input.diff.raw }];

  emit(
    'info',
    mode === 'map-reduce'
      ? `Large diff → map-reduce over ${input.diff.files.length} files`
      : `Reviewing ${input.diff.files.length} changed file(s) in one pass`,
  );

  const partials: Review[] = [];
  let tokensIn = 0;
  let tokensOut = 0;
  let costUsd: number | null = 0;
  let costSource: RunCostSource = 'reported';
  const raws: string[] = [];
  const usage = (): ReviewUsage => ({
    tokensIn, tokensOut, costUsd, costSource: costUsd == null ? null : costSource,
  });

  for (const chunk of chunks) {
    // Cancellation checkpoint — stop before the next (expensive) LLM call.
    input.checkCancelled?.();
    // 'map:' prefix only for the map-reduce path (one call per file). In
    // single-pass there is exactly one chunk (the whole diff) — don't mislabel it.
    emit(
      'tool',
      mode === 'map-reduce' ? `map: reviewing ${chunk.label}` : `Reviewing ${chunk.label} in one pass`,
      { file: chunk.label },
    );
    const a = assemblePrompt({ ...promptParts, diff: chunk.diffText }, Boolean(input.onModelCall));
    if (mode === 'single-pass') assembly = a.assembly;
    input.onPrompt?.(a.assembly);
    const modelCall = {
      model: input.model,
      estimated_tokens: Math.ceil(a.messages.reduce((count, message) => count + message.content.length, 0) / 4),
      blocks: a.sections?.filter(({ status }) => status !== 'omitted').map(({ name }) => name) ?? [],
      source_ids: [...new Set(['diff', ...(input.prIdentity || input.prDescription ? ['pr'] : []),
        ...(input.sourceIds ?? []).filter((id) => /^(?:pr|commits|diff|(?:ref|linked)-\d+)$/.test(id))])],
    };
    input.onModelCall?.(modelCall, a.sections);
    const res = await input.llm.completeStructured<Review>({
      model: input.model,
      schema: input.prIntent ? IntentReviewSchema : ReviewSchema,
      schemaName: 'Review',
      messages: a.messages,
      onSchemaRetry: ({ message_characters }) => input.onModelCall?.({
        ...modelCall,
        estimated_tokens: Math.ceil(message_characters / 4),
        blocks: [...modelCall.blocks, 'schema-repair'],
      }),
      maxRetries,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    });
    tokensIn += res.tokensIn;
    tokensOut += res.tokensOut;
    costUsd = costUsd == null || res.costUsd == null || !Number.isFinite(res.costUsd) || res.costUsd < 0
      ? null
      : costUsd + res.costUsd;
    // Older injected providers may return a price without a source.
    if (res.costSource !== 'reported') costSource = 'estimated';
    input.onUsage?.(usage());
    raws.push(res.raw);
    partials.push(res.data);
    emit('result', `${chunk.label}: ${res.data.findings.length} candidate finding(s)`);
  }

  const merged = reduceReviews(partials);
  emit(
    'result',
    `Reduced to ${merged.findings.length} finding(s); verdict=${merged.verdict}, score=${merged.score}`,
  );

  // SHARED citation-grounding gate (the only post-step; not duplicated per strategy).
  const ground = groundFindings(merged.findings, input.diff);
  const grounding = groundingSummary(ground);
  emit('result', `Citation grounding: ${grounding}`);

  const seenSerious: Finding[] = [];
  const filtered: FilteredFinding[] = [];
  const findings = ground.kept.filter((finding) => {
    if (input.prIntent && finding.severity !== 'CRITICAL' && finding.scope === 'out_of_scope') {
      filtered.push({ finding, filter: 'out_of_scope', reason: OUT_OF_SCOPE_REASON });
      return false;
    }
    if (finding.severity !== 'CRITICAL') return true;
    const earlier = seenSerious.find((existing) => repeatsCritical(existing, finding));
    if (earlier) {
      filtered.push({ finding, filter: 'repeated_critical', reason: `Repeats the critical finding "${earlier.title}"` });
      return false;
    }
    seenSerious.push(finding);
    return true;
  });

  // Score is derived from the findings that SURVIVED grounding (not the model's
  // self-reported number, and not the pre-grounding set) so the score, the
  // findings list, and the deterministic event always agree.
  const verdict = findings.length === ground.kept.length ? merged.verdict
    : findings.some((finding) => finding.severity === 'CRITICAL') ? 'request_changes'
      : findings.length ? 'comment' : 'approve';
  return {
    review: { ...merged, verdict, findings, score: scoreFromFindings(findings) },
    grounding,
    dropped: ground.dropped,
    filtered,
    mode,
    assembly,
    chunks: chunks.map((c) => ({ label: c.label })),
    ...usage(),
    raw: raws.join('\n---\n'),
  };
}
