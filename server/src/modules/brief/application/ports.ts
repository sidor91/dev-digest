import type { ChatMessage } from '@devdigest/shared/adapters';
import type { BriefChangedFileFact, BriefPromptFacts, BriefPromptInput } from '../domain/facts.js';
import type { BriefRiskSeverity } from '../domain/output-check.js';

/**
 * Ports of the PR Brief use cases. The infrastructure layer implements them
 * (`infrastructure/brief-store.ts`, `pull-facts.ts`, `issue-reader.ts`,
 * `documents.ts`, `prompt.ts`, `brief-writer.ts`) and `composition.ts` wires
 * them. Types here are declared locally so this layer stays free of zod,
 * Drizzle, and the shared wire contracts; `StoredBrief` has the shape of the
 * wire `PrBrief`, so a stored brief is served unchanged.
 */

// ---- Failures ----

/** Why a generation failed (the wire `BriefErrorCode` without `already_generating`). */
export type BriefFailureCode = 'missing_api_key' | 'provider_error' | 'timeout' | 'invalid_output' | 'internal';

/** Every error code of a failed or refused generation (the wire enum `BriefErrorCode`). */
export type BriefErrorCode = BriefFailureCode | 'already_generating';

/**
 * The fixed English message of each code (plan D10). Raw provider text is
 * never shown to the user; it goes only to the server log, cut short.
 */
export const BRIEF_ERROR_MESSAGES: Readonly<Record<BriefErrorCode, string>> = {
  missing_api_key: 'No API key is set for the Risk Brief model provider. Add one in Settings.',
  provider_error: 'The model provider returned an error. Try again later.',
  timeout: 'The model did not answer in time. Try again.',
  invalid_output: 'The model returned a brief in an unexpected format. Try again.',
  internal: 'The brief could not be generated because of an internal error.',
  already_generating: 'A brief for this pull request is already being generated.',
};

/** A failed generation as reported: a code and its fixed message. */
export interface BriefFailure {
  code: BriefFailureCode;
  message: string;
}

/** Tokens and cost a finished model call reported. */
export interface BriefCallUsage {
  tokensIn: number;
  tokensOut: number;
  costUsd: number | null;
}

/** An error that already knows its generation code. */
export class BriefGenerationError extends Error {
  /**
   * Set when the failed operation may still be running, such as a provider
   * call abandoned at the deadline. Resolves, never rejects, once it has
   * settled. The service keeps the pull request generating until then, so a
   * retry cannot overlap a call that is still billed (plan D9).
   */
  readonly settled?: Promise<void>;
  /**
   * What the finished model call reported, when it finished and its output
   * was then rejected. Only for the server log (AC-17): the call was billed.
   */
  readonly usage?: BriefCallUsage;

  constructor(
    readonly code: BriefFailureCode,
    options?: { cause?: unknown; settled?: Promise<void>; usage?: BriefCallUsage },
  ) {
    super(BRIEF_ERROR_MESSAGES[code], options);
    this.name = 'BriefGenerationError';
    if (options?.settled) this.settled = options.settled;
    if (options?.usage) this.usage = options.usage;
  }
}

/** Maps any error thrown by a generation to its code and fixed message. */
export type ClassifyBriefError = (error: unknown) => BriefFailure;

// ---- Stored brief (the wire `PrBrief`) ----

export type BriefBlastDegradedReason = 'flag_off' | 'index_failed' | 'index_partial' | 'repo_too_large' | 'no_data';

/** The blast radius as the blast module serves it (the wire `BlastRadius`). */
export interface BriefBlastSnapshot {
  changed_symbols: { name: string; file: string; kind: string }[];
  downstream: {
    symbol: string;
    callers: { name: string; file: string; line: number }[];
    endpoints_affected: string[];
    crons_affected: string[];
  }[];
  summary: string;
  degraded?: boolean;
  reason?: BriefBlastDegradedReason;
  link_sha?: string;
}

/** Intent as stored with the brief (the wire `Intent`). */
export interface BriefIntentSnapshot {
  intent: string;
  in_scope: string[];
  out_of_scope: string[];
}

export interface BriefRisk {
  kind: string;
  title: string;
  explanation: string;
  severity: BriefRiskSeverity;
  file_refs: string[];
}

export interface BriefFocusItem {
  file: string;
  line: number;
  reason: string;
}

/** An input name: a fixed fact, or one attached document `document:<path>`. */
export type BriefInputName = BriefPromptInput | 'documents';

export type BriefMissingReason =
  | 'not_generated'
  | 'unavailable'
  | 'none'
  | 'over_budget'
  | `degraded:${BriefBlastDegradedReason}`;

export interface BriefInputs {
  used: { input: BriefInputName; cut: boolean }[];
  missing: { input: BriefInputName; reason: BriefMissingReason }[];
}

/** The wire `PrHistoryItem`. */
export interface BriefHistoryItem {
  pr_number: number;
  title: string;
  merged_at: string;
  author: string;
  files_overlap: string[];
  notes: string;
}

export interface StoredBrief {
  summary: string;
  risks: { risks: BriefRisk[] };
  review_focus: BriefFocusItem[];
  /** The Intent given to the model, or null when it was missing. */
  intent: BriefIntentSnapshot | null;
  /** The blast radius given to the model, or null when it was missing. */
  blast: BriefBlastSnapshot | null;
  /** PR history is out of scope (spec, Non-goals): a generation writes it empty. */
  history: { history: BriefHistoryItem[] };
  inputs: BriefInputs;
  head_sha: string;
  /** ISO 8601 date-time in UTC (`Z`). */
  generated_at: string;
  model: string;
  tokens_in: number;
  tokens_out: number;
  cost_usd: number | null;
}

// ---- Storage ----

/** The workspace-scoped pull request a brief belongs to. */
export interface BriefPull {
  id: string;
  repoId: string;
  owner: string;
  name: string;
  number: number;
  /** The pull request's current head commit. */
  headSha: string;
}

export interface BriefStore {
  /** The pull request when it belongs to the workspace, else undefined (AC-22). */
  findPull(workspaceId: string, prId: string): Promise<BriefPull | undefined>;
  /** The stored brief, or null when there is none or the stored row does not parse. */
  read(prId: string): Promise<StoredBrief | null>;
  /**
   * Replaces the pull request's brief in one statement. Returns false and
   * writes nothing when the pull request no longer exists.
   */
  replace(prId: string, brief: StoredBrief): Promise<boolean>;
}

// ---- Facts ----

/** The workspace and the pull request a generation reads facts for. */
export interface BriefFactScope {
  workspaceId: string;
  pull: BriefPull;
}

/** The stored Intent of the pull request (plan D8). */
export type BriefIntentFact =
  | {
      status: 'ready';
      intent: { intent: string; in_scope: string[]; out_of_scope: string[]; risk_areas: string[] };
    }
  | { status: 'not_generated' }
  | { status: 'unavailable' };

/** The pull request's own facts from its stored revision. */
export interface BriefPullFact {
  title: string;
  body: string | null;
  linkedIssueNumber: number | null;
  /** False when the stored diff belongs to another head (an old sync). */
  matchingDiff: boolean;
  /** Changed files with role and changed line ranges; empty when the diff does not match. */
  changedFiles: BriefChangedFileFact[];
}

export interface BriefLinkedIssue {
  number: number;
  title: string;
  body: string;
}

export interface BriefFinding {
  file: string;
  /** Start line; 0 or less when the finding has no line. */
  line: number;
  severity: string;
  title: string;
}

/** One attached document: its text at the pull request head, or null when it could not be read. */
export interface BriefDocumentRead {
  path: string;
  text: string | null;
}

/**
 * Reads the facts of one generation. The service treats a read that throws
 * as `unavailable` (except `pull`, whose failure fails the generation).
 */
export interface BriefFactReader {
  /** The stored revision; undefined when the pull request is gone. */
  pull(scope: BriefFactScope): Promise<BriefPullFact | undefined>;
  intent(scope: BriefFactScope): Promise<BriefIntentFact>;
  /** The blast radius; undefined when it cannot be read. */
  blast(scope: BriefFactScope): Promise<BriefBlastSnapshot | undefined>;
  /** The linked issue; null when it cannot be read (no token, error, timeout). */
  linkedIssue(scope: BriefFactScope, issueNumber: number): Promise<BriefLinkedIssue | null>;
  /** Findings of the latest review of kind `review`; null when no review exists. */
  latestFindings(scope: BriefFactScope): Promise<BriefFinding[] | null>;
  /** Every attached document path once, sorted or not, with its text at the head. */
  documents(scope: BriefFactScope): Promise<BriefDocumentRead[]>;
}

// ---- Prompt ----

/** The built prompt and which fact blocks fit the input budget. */
export interface BriefPromptResult {
  messages: ChatMessage[];
  /** Tokens of the system and user texts (AC-26). */
  countedTokens: number;
  /** Blocks sent, in order; `cut` when shortened to fit. */
  included: { input: BriefPromptInput; cut: boolean }[];
  /** Blocks left out because no room was left (`over_budget`). */
  omitted: BriefPromptInput[];
  /** Changed files listed to the model. */
  listedChangedFiles: string[];
  /** Blast radius caller files listed to the model. */
  listedCallerFiles: string[];
}

export type BuildBriefPrompt = (facts: BriefPromptFacts) => Promise<BriefPromptResult>;

// ---- Model ----

/** What the model writes (plan D6). */
export interface BriefDraft {
  summary: string;
  risks: BriefRisk[];
  review_focus: BriefFocusItem[];
}

export interface BriefDraftResult {
  data: BriefDraft;
  model: string;
  tokensIn: number;
  tokensOut: number;
  costUsd: number | null;
}

/**
 * The model resolved for a workspace's "Risk Brief" feature. Resolving fails
 * (missing API key) before any fact read, so no call is made (AC-20).
 */
export interface BriefWriter {
  /** The requested model id from Settings. */
  model: string;
  /** Exactly one model call (AC-16). */
  write(messages: ChatMessage[]): Promise<BriefDraftResult>;
}

export type ResolveBriefWriter = (workspaceId: string) => Promise<BriefWriter>;

// ---- Log ----

/** A Pino-compatible logger. Lines never carry prompt, document, or model text. */
export interface BriefLog {
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
}
