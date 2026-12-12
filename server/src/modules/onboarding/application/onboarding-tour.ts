import { availabilityFor, isOutOfDate, type Availability, type AvailabilityReason } from '../domain/availability.js';
import { selectCriticalPaths } from '../domain/critical-paths.js';
import { pickFirstTasks, scanMarkers, selectScanFiles } from '../domain/first-tasks.js';
import type { EndpointFile, ImportEdge, RankedFile } from '../domain/index-rows.js';
import { ABANDONED_CALL_GRACE_MS, ONBOARDING_MODEL_TIMEOUT_MS } from '../domain/limits.js';
import { buildReadingPath, choosePrimaryEntry, rankMap } from '../domain/reading-path.js';
import { attachReasons } from '../domain/reasons.js';
import { runFileText, selectRunFiles } from '../domain/run-files.js';
import { keepRunSteps, runFolders } from '../domain/run-steps.js';
import {
  GenerationError,
  type BuildTourPrompt,
  type CheckoutReader,
  type ClassifyGenerationError,
  type GenerationFailure,
  type ResolveTourWriter,
  type StoredTour,
  type TourRepo,
  type TourStore,
} from './ports.js';

/**
 * Onboarding tour use cases: read the tour state, and start one generation.
 *
 * A generation runs in the background after the start request returns. Its
 * running and failed status live only in this service's memory (plan
 * decision 7, Q6 (a)): a server restart clears both, so a repository never
 * stays "running" after a crash. Not run through `JobRunner`, whose retries
 * would make extra model calls.
 */

export interface TourScope {
  workspaceId: string;
  repoId: string;
}

/** The parts of the repository index state the tour reads. */
export interface TourIndexState {
  status: 'full' | 'partial' | 'degraded' | 'failed';
  lastIndexedSha: string;
  filesIndexed: number;
  updatedAt: Date;
}

/**
 * The repository index reads of a generation (the repo-intel facade). Array
 * reads are empty when the index is degraded or indexing is off.
 */
export interface TourIndex {
  getIndexState(repoId: string): Promise<TourIndexState>;
  /** Every ranked file, rank descending. */
  getRankedFiles(repoId: string): Promise<RankedFile[]>;
  /** The junk-filtered ranking (tests, configs, declarations, migrations, fixtures dropped), rank descending. */
  getEligibleRanked(repoId: string): Promise<string[]>;
  getImportEdges(repoId: string): Promise<ImportEdge[]>;
  getEndpointFiles(repoId: string): Promise<EndpointFile[]>;
  /** The repository map text; empty when there is none. */
  getRepoMap(repoId: string): Promise<string>;
}

/** A Pino-compatible logger. Lines never carry prompt or repository file text. */
export interface TourLog {
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
}

export interface OnboardingTourDeps {
  store: TourStore;
  index: TourIndex;
  checkout: CheckoutReader;
  /** The clone has its own `.git` folder (a check, not a file read). */
  hasCheckout(repo: TourRepo): Promise<boolean>;
  buildPrompt: BuildTourPrompt;
  resolveWriter: ResolveTourWriter;
  classifyError: ClassifyGenerationError;
  /** The `REPO_INTEL_ENABLED` setting. */
  repoIntelEnabled: boolean;
  log: TourLog;
  now?: () => Date;
}

export interface TourGeneration {
  status: 'idle' | 'running' | 'failed';
  error: GenerationFailure | null;
}

export interface TourState {
  availability: Availability;
  generation: TourGeneration;
  outOfDate: boolean;
  tour: StoredTour | null;
}

export type StartGenerationResult =
  | { kind: 'not_found' }
  | { kind: 'unavailable'; reason: AvailabilityReason }
  | { kind: 'running'; generation: TourGeneration };

const RUNNING: TourGeneration = { status: 'running', error: null };

interface Snapshot {
  repo: TourRepo;
  indexState: TourIndexState;
  availability: Availability;
}

export class OnboardingTourService {
  /** Generations in flight, by repository id. */
  private readonly running = new Map<string, Promise<void>>();
  /** The last failure, by repository id, until the next generation starts or succeeds. */
  private readonly failures = new Map<string, GenerationFailure>();
  private readonly now: () => Date;

  constructor(private readonly deps: OnboardingTourDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  /**
   * The stored tour, the availability, and the generation status. Reads the
   * database and the index state only: no repository file and no model call.
   */
  async readTour(scope: TourScope): Promise<TourState | undefined> {
    const repo = await this.deps.store.findRepo(scope.workspaceId, scope.repoId);
    if (!repo) return undefined;
    // Taken before the tour read starts: "idle" then means any generation has
    // already stored its tour, so idle never comes with a tour read earlier
    // (the client stops polling on idle).
    const generation = this.generationOf(scope.repoId);
    const [tour, snapshot] = await Promise.all([this.deps.store.read(scope.repoId), this.snapshot(scope.repoId, repo)]);
    return {
      availability: snapshot.availability,
      generation,
      outOfDate: isOutOfDate(snapshot.indexState.lastIndexedSha, tour?.commit_sha ?? null),
      tour,
    };
  }

  /**
   * Starts a generation (plan decision 7): an unknown repository is
   * `not_found`; a generation in flight answers running without a second
   * call (checked before availability, assumption A8); an unavailable
   * repository is refused with its reason; otherwise the generation starts in
   * the background and the answer is running.
   */
  async startGeneration(scope: TourScope): Promise<StartGenerationResult> {
    const repo = await this.deps.store.findRepo(scope.workspaceId, scope.repoId);
    if (!repo) return { kind: 'not_found' };
    if (this.running.has(scope.repoId)) return { kind: 'running', generation: RUNNING };

    const snapshot = await this.snapshot(scope.repoId, repo);
    // Checked again after the awaits: another request may have started one meanwhile.
    // The check and the set below run without an await between them.
    if (this.running.has(scope.repoId)) return { kind: 'running', generation: RUNNING };
    if (!snapshot.availability.canGenerate) return { kind: 'unavailable', reason: snapshot.availability.reason };

    this.failures.delete(scope.repoId);
    const run = this.generate(scope, snapshot).finally(() => this.running.delete(scope.repoId));
    this.running.set(scope.repoId, run);
    return { kind: 'running', generation: RUNNING };
  }

  /** Resolves once every generation in flight has finished. */
  async idle(): Promise<void> {
    while (this.running.size > 0) await Promise.all([...this.running.values()]);
  }

  private generationOf(repoId: string): TourGeneration {
    if (this.running.has(repoId)) return RUNNING;
    const failure = this.failures.get(repoId);
    return failure ? { status: 'failed', error: failure } : { status: 'idle', error: null };
  }

  private async snapshot(repoId: string, repo: TourRepo): Promise<Snapshot> {
    const [indexState, checkout] = await Promise.all([
      this.deps.index.getIndexState(repoId),
      repo.clonePath === null ? Promise.resolve(false) : this.deps.hasCheckout(repo),
    ]);
    const availability = availabilityFor({
      cloned: checkout,
      repoIntelEnabled: this.deps.repoIntelEnabled,
      indexState,
    });
    return { repo, indexState, availability };
  }

  /** The background pipeline. Never rejects: every failure is recorded in memory. */
  private async generate(scope: TourScope, { repo, indexState }: Snapshot): Promise<void> {
    const started = Date.now();
    const commit = indexState.lastIndexedSha;
    try {
      const result = await this.buildTour(scope, repo, indexState);
      const written = await this.deps.store.replace(scope.repoId, result.tour);
      this.failures.delete(scope.repoId);
      if (!written) {
        this.deps.log.info({ repoId: scope.repoId, commit }, 'onboarding tour discarded: repository removed');
        return;
      }
      const { tour } = result;
      this.deps.log.info(
        {
          repoId: scope.repoId,
          commit,
          model: tour.model,
          tokens_in: tour.tokens_in,
          tokens_out: tour.tokens_out,
          cost_usd: tour.cost_usd,
          critical_paths: tour.critical_paths.length,
          reading_path: tour.reading_path.length,
          run_steps: tour.run_steps.length,
          first_tasks: tour.first_tasks.length,
          blocks_included: result.included,
          blocks_omitted: result.omitted,
          durationMs: Date.now() - started,
        },
        'onboarding tour generated',
      );
    } catch (error) {
      const failure = this.deps.classifyError(error);
      const draining = error instanceof GenerationError ? error.settled : undefined;
      this.deps.log.warn(
        {
          repoId: scope.repoId,
          commit,
          code: failure.code,
          draining: draining !== undefined,
          ...errorFields(error),
          durationMs: Date.now() - started,
        },
        'onboarding tour generation failed',
      );
      // A call abandoned at the deadline may still run and be billed: the
      // repository stays running (no error shown yet, no new start) until it
      // settles, at most the model deadline plus a grace, and only then
      // reports the failure (AC-11, G-3).
      if (draining) await settledWithin(draining, ONBOARDING_MODEL_TIMEOUT_MS + ABANDONED_CALL_GRACE_MS);
      this.failures.set(scope.repoId, failure);
    }
  }

  private async buildTour(
    scope: TourScope,
    repo: TourRepo,
    indexState: TourIndexState,
  ): Promise<{ tour: StoredTour; included: number; omitted: number }> {
    const { repoId } = scope;
    const commit = indexState.lastIndexedSha;
    // Resolved first: a missing API key fails before any file read or call.
    const writer = await this.deps.resolveWriter(scope.workspaceId);

    const [ranked, eligible, edges, endpointFiles, repoMap] = await Promise.all([
      this.deps.index.getRankedFiles(repoId),
      this.deps.index.getEligibleRanked(repoId),
      this.deps.index.getImportEdges(repoId),
      this.deps.index.getEndpointFiles(repoId),
      this.deps.index.getRepoMap(repoId),
    ]);
    const rankOf = rankMap(ranked);
    // The eligible read orders by rank only; take the ranked order (rank
    // descending, then path) so files of equal rank always list the same way.
    const eligibleSet = new Set(eligible);
    const eligibleRanked = [...new Set(ranked.map((file) => file.path))].filter((path) => eligibleSet.has(path));
    const criticalPaths = selectCriticalPaths(eligibleRanked, edges);
    const readingPath = buildReadingPath(choosePrimaryEntry({ ranked, eligibleRanked, endpointFiles }), edges, rankOf);

    const ref = { owner: repo.owner, name: repo.name };
    const tree = await this.deps.checkout.listTree(ref, commit);
    const runCandidates = selectRunFiles(tree);
    const scanPaths = selectScanFiles(
      ranked.map((file) => file.path),
      tree,
    );
    const [rawRunFiles, scanFiles] = await Promise.all([
      this.deps.checkout.readRunFiles(ref, commit, runCandidates.map((file) => file.path)),
      this.deps.checkout.readScanFiles(ref, commit, scanPaths),
    ]);
    const runFiles = runCandidates.flatMap(({ path }) => {
      const raw = rawRunFiles.get(path);
      const text = raw === undefined ? null : runFileText(path, raw);
      return text === null ? [] : [{ path, text }];
    });
    const firstTasks = pickFirstTasks(
      scanPaths.flatMap((path) => {
        const text = scanFiles.get(path);
        return text === undefined ? [] : scanMarkers(path, text);
      }),
      rankOf,
    );

    const prompt = await this.deps.buildPrompt({
      criticalPaths,
      readingPath,
      endpointFiles,
      // The prompt keeps only the top endpoint files; rank decides which.
      endpointRanks: rankOf,
      repoMap,
      runFiles,
    });
    const draft = await writer.write(prompt.messages);

    const criticalReasons = attachReasons(
      criticalPaths.map((file) => file.path),
      draft.data.critical_path_reasons,
    );
    const runSteps = keepRunSteps(draft.data.run_steps, runFolders(runFiles, tree));
    const tour: StoredTour = {
      commit_sha: commit,
      files_indexed: indexState.filesIndexed,
      generated_at: this.now().toISOString(),
      model: draft.model,
      tokens_in: draft.tokensIn,
      tokens_out: draft.tokensOut,
      cost_usd: draft.costUsd,
      architecture: { summary_md: draft.data.architecture_md, diagram: draft.data.diagram },
      critical_paths: criticalPaths.map((file, index) => ({
        path: file.path,
        importers: file.importers,
        reason: criticalReasons[index]!.reason,
      })),
      run_steps: runSteps.map((step) => ({
        folder: step.folder,
        command: step.command,
        note: step.note,
        source_path: step.sourcePath,
      })),
      reading_path: attachReasons(readingPath, draft.data.reading_path_reasons),
      first_tasks: firstTasks.map(({ path, line, marker, text }) => ({ path, line, marker, text })),
    };
    return { tour, included: prompt.included.length, omitted: prompt.omitted.length };
  }
}

/**
 * Waits for an abandoned call to settle, at most `ms`: a promise that never
 * settles must not keep its repository running forever.
 */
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

/** Characters of a provider or Git error message kept in the server log. */
const LOGGED_CAUSE_CHARS = 300;

/**
 * The error's name and its cause, for the server log only, so a failure can
 * be diagnosed (server INSIGHTS 2026-12-04 on failed runs that kept no
 * reason). The user sees only the fixed message of the code.
 */
function errorFields(error: unknown): Record<string, unknown> {
  const name = error instanceof Error ? error.name : typeof error;
  const cause = error instanceof Error ? ((error as { cause?: unknown }).cause ?? error) : undefined;
  return {
    error: name,
    cause: cause instanceof Error ? cause.name : undefined,
    causeMessage: cause instanceof Error ? cause.message.slice(0, LOGGED_CAUSE_CHARS) : undefined,
  };
}
