import type { ChatMessage, RepoRef } from '@devdigest/shared/adapters';
import type { EndpointFile } from '../domain/index-rows.js';
import type { TreeFile } from '../domain/run-files.js';

/**
 * Ports of the onboarding tour use cases. The infrastructure layer implements
 * them (`infrastructure/checkout-reader.ts`, `prompt.ts`, `tour-writer.ts`,
 * `tour-store.ts`) and `composition.ts` wires them. Types here are declared
 * locally so this layer stays free of zod, Drizzle, and the shared wire
 * contracts.
 */

// ---- Failures ----

/** Why a generation failed (plan decision 9; the wire enum `OnboardingErrorCode`). */
export type GenerationErrorCode =
  | 'missing_api_key'
  | 'provider_error'
  | 'timeout'
  | 'invalid_output'
  | 'checkout_unavailable'
  | 'internal';

/**
 * The fixed English message shown for each code. Raw provider or Git text is
 * never shown to the user.
 */
export const GENERATION_ERROR_MESSAGES: Readonly<Record<GenerationErrorCode, string>> = {
  missing_api_key: 'No API key is set for the Onboarding Tour model provider. Add one in Settings.',
  provider_error: 'The model provider returned an error. Try again later.',
  timeout: 'The model did not answer in time. Try again.',
  invalid_output: 'The model returned a tour in an unexpected format. Try again.',
  checkout_unavailable: 'The repository files could not be read at the indexed commit.',
  internal: 'The tour could not be generated because of an internal error.',
};

/** A failed generation as stored and reported: a code and its fixed message. */
export interface GenerationFailure {
  code: GenerationErrorCode;
  message: string;
}

/** An error that already knows its generation code. */
export class GenerationError extends Error {
  /**
   * Set when the failed operation may still be running, such as a provider
   * call abandoned at the deadline (the OpenAI and Anthropic SDKs keep their
   * request and retries going). Resolves, never rejects, once it has settled.
   * The service keeps the repository busy until then, so a retry cannot
   * overlap a call that is still billed.
   */
  readonly settled?: Promise<void>;

  constructor(readonly code: GenerationErrorCode, options?: { cause?: unknown; settled?: Promise<void> }) {
    super(GENERATION_ERROR_MESSAGES[code], options);
    this.name = 'GenerationError';
    if (options?.settled) this.settled = options.settled;
  }
}

/** Maps any error thrown by a generation to its code and fixed message. */
export type ClassifyGenerationError = (error: unknown) => GenerationFailure;

// ---- Checkout ----

/**
 * Reads the repository at one commit through the Git tree, never the working
 * tree. Every method checks the clone's own `.git` first and throws a
 * `GenerationError('checkout_unavailable')` when it is missing or the commit
 * cannot be listed or read.
 */
export interface CheckoutReader {
  /** Every regular file in the commit tree (symbolic links are not listed). */
  listTree(repo: RepoRef, sha: string): Promise<TreeFile[]>;
  /**
   * The run files' raw text, read with the run-file size limit. Missing,
   * empty, too large, symbolic-link, and invalid UTF-8 files are absent.
   */
  readRunFiles(repo: RepoRef, sha: string, paths: readonly string[]): Promise<Map<string, string>>;
  /** The scan files' text, read with the scan per-file size limit; unreadable files are absent. */
  readScanFiles(repo: RepoRef, sha: string, paths: readonly string[]): Promise<Map<string, string>>;
}

// ---- Prompt ----

/** The repository content the model gets (AC-26), all of it untrusted. */
export interface TourPromptInput {
  criticalPaths: readonly { path: string; importers: number }[];
  readingPath: readonly string[];
  endpointFiles: readonly EndpointFile[];
  /**
   * File ranks used to choose which endpoint files the model gets (highest
   * first). Without it, or for an unranked file, the given order decides.
   */
  endpointRanks?: ReadonlyMap<string, number>;
  repoMap: string;
  /** Read run files with their `runFileText` text, in run-file order. */
  runFiles: readonly { path: string; text: string }[];
}

/** The built prompt and which untrusted blocks fit the token budget. */
export interface TourPrompt {
  messages: ChatMessage[];
  /** Labels of the blocks sent, in order. */
  included: string[];
  /** Labels of the blocks left out because the budget was reached. */
  omitted: string[];
}

export type BuildTourPrompt = (input: TourPromptInput) => Promise<TourPrompt>;

// ---- Model ----

/** What the model writes (plan decision 10). Files and their order come from the system. */
export interface TourDraft {
  architecture_md: string;
  diagram: string | null;
  critical_path_reasons: { path: string; reason: string }[];
  reading_path_reasons: { path: string; reason: string }[];
  run_steps: { folder: string; command: string; note: string | null }[];
}

export interface TourDraftResult {
  data: TourDraft;
  model: string;
  tokensIn: number;
  tokensOut: number;
  costUsd: number | null;
}

/**
 * The model resolved for a workspace's "Onboarding Tour" feature. Resolving
 * fails (missing API key) before any file read, so no call is made.
 */
export interface TourWriter {
  /** The requested model id from Settings. */
  model: string;
  /** Exactly one model call. */
  write(messages: ChatMessage[]): Promise<TourDraftResult>;
}

export type ResolveTourWriter = (workspaceId: string) => Promise<TourWriter>;

// ---- Storage ----

/** A stored tour, the same shape as the wire `OnboardingTour` so it is served unchanged. */
export interface StoredTour {
  commit_sha: string;
  files_indexed: number;
  /** ISO 8601 date-time. */
  generated_at: string;
  model: string;
  tokens_in: number;
  tokens_out: number;
  cost_usd: number | null;
  architecture: { summary_md: string; diagram: string | null };
  critical_paths: { path: string; importers: number; reason: string | null }[];
  run_steps: { folder: string; command: string; note: string | null; source_path: string }[];
  reading_path: { path: string; reason: string | null }[];
  first_tasks: { path: string; line: number; marker: 'TODO' | 'FIXME'; text: string }[];
}

/** The workspace-scoped repository a tour belongs to. */
export interface TourRepo {
  owner: string;
  name: string;
  fullName: string;
  clonePath: string | null;
}

export interface TourStore {
  /** The repository when it belongs to the workspace, else undefined. */
  findRepo(workspaceId: string, repoId: string): Promise<TourRepo | undefined>;
  /** The stored tour, or null when there is none or the stored row does not parse. */
  read(repoId: string): Promise<StoredTour | null>;
  /**
   * Replaces the repository's tour in one statement. Returns false and writes
   * nothing when the repository no longer exists (removed during generation).
   */
  replace(repoId: string, tour: StoredTour): Promise<boolean>;
}
