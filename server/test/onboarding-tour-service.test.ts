import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, RepoRef } from '@devdigest/shared/adapters';
import {
  OnboardingTourService,
  type OnboardingTourDeps,
  type TourIndexState,
} from '../src/modules/onboarding/application/onboarding-tour.js';
import {
  GENERATION_ERROR_MESSAGES,
  GenerationError,
  type GenerationFailure,
  type StoredTour,
  type TourDraft,
  type TourDraftResult,
  type TourPromptInput,
  type TourRepo,
} from '../src/modules/onboarding/application/ports.js';
import { createTourPromptBuilder } from '../src/modules/onboarding/infrastructure/prompt.js';
import { ONBOARDING_MODEL_TIMEOUT_MS } from '../src/modules/onboarding/domain/limits.js';

/**
 * T7 use cases with stub ports: the in-memory running and failed status, one
 * model call per generation, and how a stored tour is assembled.
 */

const SCOPE = { workspaceId: 'ws-1', repoId: 'repo-1' };
const REPO: TourRepo = { owner: 'acme', name: 'api', fullName: 'acme/api', clonePath: '/clones/acme/api' };
const NOW = new Date('2026-12-07T10:00:00.000Z');

const README = '# API\n\nRun `pnpm install` first.\n';
const PACKAGE_JSON = '{\n  "name": "api",\n  "scripts": { "dev": "tsx src/server.ts" }\n}\n';

const DRAFT: TourDraft = {
  architecture_md: 'The **server** wires the app.',
  diagram: 'flowchart LR\n  server --> app',
  critical_path_reasons: [
    { path: 'src/ghost.ts', reason: 'Not a listed file.' },
    { path: 'src/app.ts', reason: 'Builds the app.' },
  ],
  reading_path_reasons: [{ path: 'src/server.ts', reason: 'Start here.' }],
  run_steps: [
    { folder: '', command: 'pnpm install', note: 'Install dependencies.' },
    { folder: '', command: 'rm -rf /', note: null },
  ],
};

const PREVIOUS: StoredTour = {
  commit_sha: 'old-sha',
  files_indexed: 1,
  generated_at: '2026-12-01T00:00:00.000Z',
  model: 'old-model',
  tokens_in: 1,
  tokens_out: 1,
  cost_usd: null,
  architecture: { summary_md: 'Old.', diagram: null },
  critical_paths: [],
  run_steps: [],
  reading_path: [],
  first_tasks: [],
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const classifyError = (error: unknown): GenerationFailure => {
  const code = error instanceof GenerationError ? error.code : 'internal';
  return { code, message: GENERATION_ERROR_MESSAGES[code] };
};

interface Harness {
  deps: OnboardingTourDeps;
  stored: Map<string, StoredTour>;
  writes: ChatMessage[][];
  prompts: TourPromptInput[];
  listTreeCalls: number;
  logs: { level: 'info' | 'warn'; fields: Record<string, unknown>; message: string }[];
}

interface HarnessOptions {
  write?: (messages: ChatMessage[]) => Promise<TourDraftResult>;
  resolveWriterError?: unknown;
  previous?: StoredTour;
  replaceResult?: boolean;
  indexState?: Partial<TourIndexState>;
  stored?: Map<string, StoredTour>;
}

function success(): Promise<TourDraftResult> {
  return Promise.resolve({ data: DRAFT, model: 'test-model', tokensIn: 1200, tokensOut: 300, costUsd: 0.0042 });
}

function harness(options: HarnessOptions = {}): Harness {
  const stored = options.stored ?? new Map<string, StoredTour>();
  if (options.previous) stored.set(SCOPE.repoId, options.previous);
  const h: Harness = { stored, writes: [], prompts: [], listTreeCalls: 0, logs: [], deps: undefined as never };
  const write = options.write ?? success;
  h.deps = {
    store: {
      findRepo: async (workspaceId, repoId) =>
        workspaceId === SCOPE.workspaceId && repoId === SCOPE.repoId ? REPO : undefined,
      read: async (repoId) => stored.get(repoId) ?? null,
      replace: async (repoId, tour) => {
        if (options.replaceResult === false) return false;
        stored.set(repoId, tour);
        return true;
      },
    },
    index: {
      getIndexState: async () => ({
        status: 'full',
        lastIndexedSha: 'sha-1',
        filesIndexed: 3,
        updatedAt: new Date('2026-12-06T00:00:00Z'),
        ...options.indexState,
      }),
      getRankedFiles: async () => [
        { path: 'src/server.ts', rank: 0.9 },
        { path: 'src/app.ts', rank: 0.8 },
        { path: 'src/util.ts', rank: 0.5 },
      ],
      getEligibleRanked: async () => ['src/server.ts', 'src/app.ts', 'src/util.ts'],
      getImportEdges: async () => [
        { from: 'src/server.ts', to: 'src/app.ts' },
        { from: 'src/app.ts', to: 'src/util.ts' },
      ],
      getEndpointFiles: async () => [],
      getRepoMap: async () => 'src/server.ts: main()',
    },
    checkout: {
      listTree: async (_repo: RepoRef, _sha: string) => {
        h.listTreeCalls += 1;
        return [
          { path: 'README.md', bytes: README.length },
          { path: 'package.json', bytes: PACKAGE_JSON.length },
          { path: 'src/server.ts', bytes: 40 },
          { path: 'src/app.ts', bytes: 40 },
          { path: 'src/util.ts', bytes: 40 },
        ];
      },
      readRunFiles: async (_repo, _sha, paths) =>
        new Map(
          paths.flatMap((path): [string, string][] =>
            path === 'README.md' ? [[path, README]] : path === 'package.json' ? [[path, PACKAGE_JSON]] : [],
          ),
        ),
      readScanFiles: async (_repo, _sha, paths) =>
        new Map(paths.includes('src/app.ts') ? [['src/app.ts', 'export {};\n// TODO: split the app\n']] : []),
    },
    hasCheckout: async () => true,
    buildPrompt: async (input) => {
      h.prompts.push(input);
      return { messages: [{ role: 'user', content: 'prompt' }], included: [], omitted: [] };
    },
    resolveWriter: async () => {
      if (options.resolveWriterError !== undefined) throw options.resolveWriterError;
      return {
        model: 'test-model',
        write: (messages) => {
          h.writes.push(messages);
          return write(messages);
        },
      };
    },
    classifyError,
    repoIntelEnabled: true,
    log: {
      info: (fields, message) => h.logs.push({ level: 'info', fields, message }),
      warn: (fields, message) => h.logs.push({ level: 'warn', fields, message }),
    },
    now: () => NOW,
  };
  return h;
}

describe('onboarding tour service', () => {
  it('answers running to a second start while the first is pending and makes one model call', async () => {
    const pending = deferred<TourDraftResult>();
    const h = harness({ write: () => pending.promise });
    const service = new OnboardingTourService(h.deps);

    const first = await service.startGeneration(SCOPE);
    const second = await service.startGeneration(SCOPE);
    expect(first).toEqual({ kind: 'running', generation: { status: 'running', error: null } });
    expect(second).toEqual({ kind: 'running', generation: { status: 'running', error: null } });
    expect((await service.readTour(SCOPE))?.generation).toEqual({ status: 'running', error: null });

    pending.resolve(await success());
    await service.idle();

    expect(h.writes).toHaveLength(1);
    const state = await service.readTour(SCOPE);
    expect(state?.generation).toEqual({ status: 'idle', error: null });
    expect(state?.tour?.commit_sha).toBe('sha-1');
  });

  it('lets two concurrent starts make only one model call', async () => {
    const h = harness();
    const service = new OnboardingTourService(h.deps);
    const results = await Promise.all([service.startGeneration(SCOPE), service.startGeneration(SCOPE)]);
    await service.idle();
    expect(results.map((r) => r.kind)).toEqual(['running', 'running']);
    expect(h.writes).toHaveLength(1);
  });

  it('stores the tour from the indexed commit with system files, model reasons, kept run steps, and first tasks', async () => {
    const h = harness();
    const service = new OnboardingTourService(h.deps);
    await service.startGeneration(SCOPE);
    await service.idle();

    expect(h.prompts).toEqual([
      {
        criticalPaths: [
          { path: 'src/server.ts', importers: 0 },
          { path: 'src/app.ts', importers: 1 },
          { path: 'src/util.ts', importers: 1 },
        ],
        readingPath: ['src/server.ts', 'src/app.ts', 'src/util.ts'],
        endpointFiles: [],
        endpointRanks: new Map([
          ['src/server.ts', 0.9],
          ['src/app.ts', 0.8],
          ['src/util.ts', 0.5],
        ]),
        repoMap: 'src/server.ts: main()',
        runFiles: [
          { path: 'README.md', text: README },
          { path: 'package.json', text: JSON.stringify({ dev: 'tsx src/server.ts' }, null, 2) },
        ],
      },
    ]);
    expect(h.stored.get(SCOPE.repoId)).toEqual({
      commit_sha: 'sha-1',
      files_indexed: 3,
      generated_at: NOW.toISOString(),
      model: 'test-model',
      tokens_in: 1200,
      tokens_out: 300,
      cost_usd: 0.0042,
      architecture: { summary_md: DRAFT.architecture_md, diagram: DRAFT.diagram },
      critical_paths: [
        { path: 'src/server.ts', importers: 0, reason: null },
        { path: 'src/app.ts', importers: 1, reason: 'Builds the app.' },
        { path: 'src/util.ts', importers: 1, reason: null },
      ],
      run_steps: [{ folder: '', command: 'pnpm install', note: 'Install dependencies.', source_path: 'README.md' }],
      reading_path: [
        { path: 'src/server.ts', reason: 'Start here.' },
        { path: 'src/app.ts', reason: null },
        { path: 'src/util.ts', reason: null },
      ],
      first_tasks: [{ path: 'src/app.ts', line: 2, marker: 'TODO', text: 'TODO: split the app' }],
    });
  });

  it('logs one line per finished generation with tokens and cost and no prompt or file text', async () => {
    const h = harness();
    const service = new OnboardingTourService(h.deps);
    await service.startGeneration(SCOPE);
    await service.idle();

    const lines = h.logs.filter((line) => line.message === 'onboarding tour generated');
    expect(lines).toHaveLength(1);
    expect(lines[0]!.level).toBe('info');
    expect(lines[0]!.fields).toMatchObject({
      repoId: SCOPE.repoId,
      commit: 'sha-1',
      model: 'test-model',
      tokens_in: 1200,
      tokens_out: 300,
      cost_usd: 0.0042,
      critical_paths: 3,
      reading_path: 3,
      run_steps: 1,
      first_tasks: 1,
    });
    expect(typeof lines[0]!.fields.durationMs).toBe('number');
    const logged = JSON.stringify(h.logs);
    expect(logged).not.toContain('prompt');
    expect(logged).not.toContain('pnpm install');
    expect(logged).not.toContain('TODO');
  });

  it('keeps the previous tour and reports the code when the generation fails', async () => {
    const h = harness({ previous: PREVIOUS, write: () => Promise.reject(new GenerationError('timeout')) });
    const service = new OnboardingTourService(h.deps);
    await service.startGeneration(SCOPE);
    await service.idle();

    const state = await service.readTour(SCOPE);
    expect(state?.tour).toEqual(PREVIOUS);
    expect(state?.generation).toEqual({
      status: 'failed',
      error: { code: 'timeout', message: GENERATION_ERROR_MESSAGES.timeout },
    });
    const failed = h.logs.filter((line) => line.message === 'onboarding tour generation failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]!.fields).toMatchObject({ repoId: SCOPE.repoId, code: 'timeout' });
  });

  it('fails with missing_api_key before reading any file or calling the model', async () => {
    const h = harness({ resolveWriterError: Object.assign(new Error('no key'), { code: 'config_error' }) });
    const service = new OnboardingTourService({
      ...h.deps,
      classifyError: (error) =>
        (error as { code?: string }).code === 'config_error'
          ? { code: 'missing_api_key', message: GENERATION_ERROR_MESSAGES.missing_api_key }
          : classifyError(error),
    });
    await service.startGeneration(SCOPE);
    await service.idle();

    expect((await service.readTour(SCOPE))?.generation.error?.code).toBe('missing_api_key');
    expect(h.listTreeCalls).toBe(0);
    expect(h.writes).toHaveLength(0);
  });

  it('clears a failure when the next generation starts and when it succeeds', async () => {
    let fail = true;
    const pending = deferred<void>();
    const h = harness({
      write: async () => {
        if (fail) throw new GenerationError('provider_error');
        await pending.promise;
        return success();
      },
    });
    const service = new OnboardingTourService(h.deps);
    await service.startGeneration(SCOPE);
    await service.idle();
    expect((await service.readTour(SCOPE))?.generation.status).toBe('failed');

    fail = false;
    await service.startGeneration(SCOPE);
    expect((await service.readTour(SCOPE))?.generation).toEqual({ status: 'running', error: null });
    pending.resolve();
    await service.idle();
    expect((await service.readTour(SCOPE))?.generation).toEqual({ status: 'idle', error: null });
  });

  it('stays running after a timeout until the abandoned provider call settles, so a retry cannot overlap it (AC-11)', async () => {
    const inner = deferred<void>();
    let attempt = 0;
    const h = harness({
      write: () => {
        attempt += 1;
        return attempt === 1
          ? Promise.reject(new GenerationError('timeout', { settled: inner.promise }))
          : success();
      },
    });
    const service = new OnboardingTourService(h.deps);
    await service.startGeneration(SCOPE);
    // Let the pipeline reach the model call and fail with the timeout.
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(h.writes).toHaveLength(1);

    expect((await service.readTour(SCOPE))?.generation).toEqual({ status: 'running', error: null });
    expect(await service.startGeneration(SCOPE)).toEqual({ kind: 'running', generation: { status: 'running', error: null } });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(h.writes).toHaveLength(1);

    inner.resolve();
    await service.idle();
    expect((await service.readTour(SCOPE))?.generation).toEqual({
      status: 'failed',
      error: { code: 'timeout', message: GENERATION_ERROR_MESSAGES.timeout },
    });

    await service.startGeneration(SCOPE);
    await service.idle();
    expect(h.writes).toHaveLength(2);
    expect((await service.readTour(SCOPE))?.generation).toEqual({ status: 'idle', error: null });
  });

  describe('a provider call that never settles after the timeout', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('stops waiting at the model deadline plus a 15 s grace, then reports the timeout and allows a new start', async () => {
      vi.useFakeTimers();
      let attempt = 0;
      const h = harness({
        write: () => {
          attempt += 1;
          return attempt === 1
            ? Promise.reject(new GenerationError('timeout', { settled: new Promise<void>(() => {}) }))
            : success();
        },
      });
      const service = new OnboardingTourService(h.deps);
      await service.startGeneration(SCOPE);
      await vi.advanceTimersByTimeAsync(0);
      expect(h.writes).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(ONBOARDING_MODEL_TIMEOUT_MS + 15_000 - 1);
      expect((await service.readTour(SCOPE))?.generation).toEqual({ status: 'running', error: null });

      await vi.advanceTimersByTimeAsync(1);
      expect((await service.readTour(SCOPE))?.generation).toEqual({
        status: 'failed',
        error: { code: 'timeout', message: GENERATION_ERROR_MESSAGES.timeout },
      });

      await service.startGeneration(SCOPE);
      await vi.advanceTimersByTimeAsync(0);
      await service.idle();
      expect(h.writes).toHaveLength(2);
    });
  });

  it('never reports idle together with the tour read before the generation stored the new one', async () => {
    const pending = deferred<TourDraftResult>();
    const h = harness({ previous: PREVIOUS, write: () => pending.promise });
    const holdRead = deferred<void>();
    let hold = false;
    const service = new OnboardingTourService({
      ...h.deps,
      store: {
        ...h.deps.store,
        // Reads the row at call time, then answers late (a slow query).
        read: async (repoId) => {
          const value = h.stored.get(repoId) ?? null;
          if (hold) await holdRead.promise;
          return value;
        },
      },
    });
    await service.startGeneration(SCOPE);
    await new Promise((resolve) => setTimeout(resolve, 10));

    hold = true;
    const reading = service.readTour(SCOPE);
    pending.resolve(await success());
    await service.idle();
    holdRead.resolve();
    const state = await reading;

    // The read began while the generation ran: running with the old tour, so the client polls again.
    expect(state?.generation).toEqual({ status: 'running', error: null });
    expect(state?.tour).toEqual(PREVIOUS);
  });

  it('orders equally ranked critical paths by path, whatever order the eligible list has', async () => {
    const h = harness();
    const service = new OnboardingTourService({
      ...h.deps,
      index: {
        ...h.deps.index,
        getRankedFiles: async () => [
          { path: 'src/a.ts', rank: 0.5 },
          { path: 'src/b.ts', rank: 0.5 },
        ],
        getEligibleRanked: async () => ['src/b.ts', 'src/a.ts'],
        getImportEdges: async () => [],
      },
    });
    await service.startGeneration(SCOPE);
    await service.idle();
    expect(h.prompts[0]!.criticalPaths.map((file) => file.path)).toEqual(['src/a.ts', 'src/b.ts']);
  });

  it('caps the endpoint files sent to the model by file rank, not by the order the index gave them', async () => {
    const endpointPaths = Array.from({ length: 60 }, (_, index) => `src/e${String(index).padStart(2, '0')}.ts`);
    const h = harness();
    const service = new OnboardingTourService({
      ...h.deps,
      index: {
        ...h.deps.index,
        getRankedFiles: async () => [
          { path: 'src/server.ts', rank: 0.9 },
          { path: 'src/app.ts', rank: 0.8 },
          { path: 'src/util.ts', rank: 0.5 },
          // e59 ranks highest, e00 lowest.
          ...endpointPaths.map((path, index) => ({ path, rank: index / 1000 })).reverse(),
        ],
        // Lowest rank first: a cap in the given order would keep e00..e49.
        getEndpointFiles: async () => endpointPaths.map((path) => ({ path, endpoints: ['GET /x'] })),
      },
      buildPrompt: createTourPromptBuilder({ count: () => 1 }, { loadSystemTemplate: async () => 'System.' }),
    });
    await service.startGeneration(SCOPE);
    await service.idle();

    const user = h.writes[0]!.find((message) => message.role === 'user')!.content as string;
    expect(user).toContain('src/e59.ts');
    expect(user).toContain('src/e10.ts');
    expect(user).not.toContain('src/e09.ts');
    expect(user).not.toContain('src/e00.ts');
  });

  it('discards the result and goes back to idle when the repository is removed during the generation', async () => {
    const h = harness({ replaceResult: false });
    const service = new OnboardingTourService(h.deps);
    await service.startGeneration(SCOPE);
    await service.idle();

    expect(h.stored.size).toBe(0);
    const state = await service.readTour(SCOPE);
    expect(state?.tour).toBeNull();
    expect(state?.generation).toEqual({ status: 'idle', error: null });
  });

  it('reports idle after a restart: running and failed live only in memory', async () => {
    const stored = new Map<string, StoredTour>();
    const failing = harness({ stored, write: () => Promise.reject(new GenerationError('timeout')) });
    const before = new OnboardingTourService(failing.deps);
    await before.startGeneration(SCOPE);
    await before.idle();
    expect((await before.readTour(SCOPE))?.generation.status).toBe('failed');

    const pending = deferred<TourDraftResult>();
    const running = harness({ stored, write: () => pending.promise });
    const crashed = new OnboardingTourService(running.deps);
    await crashed.startGeneration(SCOPE);
    expect((await crashed.readTour(SCOPE))?.generation.status).toBe('running');

    const restarted = new OnboardingTourService(harness({ stored }).deps);
    expect((await restarted.readTour(SCOPE))?.generation).toEqual({ status: 'idle', error: null });
    pending.resolve(await success());
    await crashed.idle();
  });

  it('answers not_found for a repository outside the workspace and makes no call', async () => {
    const h = harness();
    const service = new OnboardingTourService(h.deps);
    const other = { workspaceId: 'ws-2', repoId: SCOPE.repoId };
    expect(await service.startGeneration(other)).toEqual({ kind: 'not_found' });
    expect(await service.readTour(other)).toBeUndefined();
    await service.idle();
    expect(h.writes).toHaveLength(0);
  });

  it('refuses an unavailable repository with its reason and makes no call', async () => {
    const h = harness({ indexState: { status: 'partial' } });
    const service = new OnboardingTourService(h.deps);
    expect(await service.startGeneration(SCOPE)).toEqual({ kind: 'unavailable', reason: 'index_incomplete' });
    await service.idle();
    expect(h.writes).toHaveLength(0);
    expect(await service.readTour(SCOPE)).toMatchObject({
      availability: { canGenerate: false, reason: 'index_incomplete' },
      generation: { status: 'idle', error: null },
    });
  });

  it('reads a tour as out of date when the index moved to another commit', async () => {
    const h = harness({ previous: PREVIOUS });
    const service = new OnboardingTourService(h.deps);
    expect(await service.readTour(SCOPE)).toEqual({
      availability: { canGenerate: true, reason: null },
      generation: { status: 'idle', error: null },
      outOfDate: true,
      tour: PREVIOUS,
    });
  });
});
