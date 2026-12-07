import { describe, it, expect } from 'vitest';
import {
  availabilityFor,
  isOutOfDate,
  type AvailabilityInput,
} from '../src/modules/onboarding/domain/availability.js';
import { isTestPath } from '../src/modules/onboarding/domain/paths.js';
import { selectCriticalPaths } from '../src/modules/onboarding/domain/critical-paths.js';
import { buildReadingPath, choosePrimaryEntry, rankMap } from '../src/modules/onboarding/domain/reading-path.js';
import { attachReasons } from '../src/modules/onboarding/domain/reasons.js';

// ---------------------------------------------------------------------------
// Availability (AC-6, decision 5) and out of date (AC-19)
// ---------------------------------------------------------------------------

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);

/** A healthy baseline: cloned, indexing on, a full index row at SHA_A. */
function availability(overrides: Partial<AvailabilityInput> = {}): AvailabilityInput {
  return {
    cloned: true,
    repoIntelEnabled: true,
    indexState: { status: 'full', lastIndexedSha: SHA_A, updatedAt: new Date('2026-12-01T10:00:00Z') },
    ...overrides,
  };
}

/** The state the repo-intel facade synthesises when no index row exists. */
const noIndexRow = {
  indexState: { status: 'degraded' as const, lastIndexedSha: '', updatedAt: new Date(0) },
};
const notCloned = { cloned: false };
const intelOff = { repoIntelEnabled: false };
const failed = {
  indexState: { status: 'failed' as const, lastIndexedSha: SHA_A, updatedAt: new Date('2026-12-01T10:00:00Z') },
};
const partial = {
  indexState: { status: 'partial' as const, lastIndexedSha: SHA_A, updatedAt: new Date('2026-12-01T10:00:00Z') },
};
const degradedRow = {
  indexState: { status: 'degraded' as const, lastIndexedSha: SHA_A, updatedAt: new Date('2026-12-01T10:00:00Z') },
};

describe('availabilityFor', () => {
  it('allows generation for a cloned repository with a full index and indexing on', () => {
    expect(availabilityFor(availability())).toEqual({ canGenerate: true, reason: null });
  });

  it.each([
    ['no local copy', notCloned, 'not_cloned'],
    ['indexing turned off', intelOff, 'repo_intel_off'],
    ['no index row', noIndexRow, 'not_indexed'],
    ['a failed index', failed, 'index_failed'],
    ['a partial index', partial, 'index_incomplete'],
    ['a degraded index row', degradedRow, 'index_incomplete'],
  ])('rejects %s with its reason', (_name, overrides, reason) => {
    expect(availabilityFor(availability(overrides))).toEqual({ canGenerate: false, reason });
  });

  it('treats a failed first index (empty sha, real update time) as failed, not as not indexed', () => {
    const state = { status: 'failed' as const, lastIndexedSha: '', updatedAt: new Date('2026-12-01T10:00:00Z') };
    expect(availabilityFor(availability({ indexState: state }))).toEqual({ canGenerate: false, reason: 'index_failed' });
  });

  // First match wins: not cloned > indexing off > not indexed > failed > incomplete.
  it.each([
    ['not cloned over indexing off', { ...notCloned, ...intelOff }, 'not_cloned'],
    ['not cloned over no index row', { ...notCloned, ...noIndexRow }, 'not_cloned'],
    ['not cloned over a failed index', { ...notCloned, ...failed }, 'not_cloned'],
    ['indexing off over no index row', { ...intelOff, ...noIndexRow }, 'repo_intel_off'],
    ['indexing off over a failed index', { ...intelOff, ...failed }, 'repo_intel_off'],
    ['indexing off over a partial index', { ...intelOff, ...partial }, 'repo_intel_off'],
    ['no index row over a failed status', { indexState: { status: 'failed' as const, lastIndexedSha: '', updatedAt: new Date(0) } }, 'not_indexed'],
    ['no index row over a partial status', { indexState: { status: 'partial' as const, lastIndexedSha: '', updatedAt: new Date(0) } }, 'not_indexed'],
  ])('%s', (_name, overrides, reason) => {
    expect(availabilityFor(availability(overrides))).toEqual({ canGenerate: false, reason });
  });
});

describe('isOutOfDate', () => {
  it('is true when the indexed commit differs from the tour commit', () => {
    expect(isOutOfDate(SHA_B, SHA_A)).toBe(true);
  });

  it('is false when the indexed commit equals the tour commit', () => {
    expect(isOutOfDate(SHA_A, SHA_A)).toBe(false);
  });

  it('is false when there is no indexed commit', () => {
    expect(isOutOfDate('', SHA_A)).toBe(false);
  });

  it('is false when there is no tour', () => {
    expect(isOutOfDate(SHA_B, null)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Test-file rule (decision 4, Q3 (a))
// ---------------------------------------------------------------------------

describe('isTestPath', () => {
  it.each([
    'src/api/users.test.ts',
    'src/api/users.spec.tsx',
    'test/helpers.ts',
    'server/test/repos.it.test.ts',
    'server/tests/setup.ts',
    'src/__tests__/a.ts',
    'src/__mocks__/fs.ts',
    'src/__fixtures__/repo.ts',
    'e2e/flows/login.ts',
  ])('counts %s as a test file', (path) => {
    expect(isTestPath(path)).toBe(true);
  });

  it.each([
    'src/server.ts',
    'src/testing-utils.ts',
    'src/latest/index.ts',
    'packages/e2e/src/index.ts',
    'src/contest.ts',
  ])('does not count %s as a test file', (path) => {
    expect(isTestPath(path)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Critical paths (AC-29, AC-30)
// ---------------------------------------------------------------------------

describe('selectCriticalPaths', () => {
  it('keeps the first 5 eligible files in the given rank order', () => {
    const eligible = ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts', 'g.ts'];
    expect(selectCriticalPaths(eligible, []).map((c) => c.path)).toEqual(['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts']);
  });

  it('drops files whose name starts with styles. or constants. but keeps mystyles.ts', () => {
    const eligible = ['src/ui/styles.css.ts', 'src/constants.ts', 'src/mystyles.ts', 'src/app/constants.tsx', 'src/core.ts'];
    expect(selectCriticalPaths(eligible, []).map((c) => c.path)).toEqual(['src/mystyles.ts', 'src/core.ts']);
  });

  it('drops test files the index filter missed, such as a root-level test folder', () => {
    const eligible = ['test/helpers.ts', 'e2e/run.ts', 'src/core.ts'];
    expect(selectCriticalPaths(eligible, []).map((c) => c.path)).toEqual(['src/core.ts']);
  });

  it('drops migration and fixture files the index filter missed, such as root-level folders', () => {
    const eligible = ['migrations/0001_init.ts', 'fixtures/user.ts', 'src/a.ts'];
    expect(selectCriticalPaths(eligible, []).map((c) => c.path)).toEqual(['src/a.ts']);
  });

  it('drops migration and fixture files at any depth', () => {
    const eligible = ['server/db/migrations/0002_add.ts', 'packages/api/fixtures/orders.ts', 'src/migrationsHelper.ts', 'src/fixtures.ts'];
    expect(selectCriticalPaths(eligible, []).map((c) => c.path)).toEqual(['src/migrationsHelper.ts', 'src/fixtures.ts']);
  });

  it('counts distinct importing files, ignoring duplicate edges and self-imports', () => {
    const edges = [
      { from: 'src/a.ts', to: 'src/core.ts' },
      { from: 'src/a.ts', to: 'src/core.ts' },
      { from: 'src/b.ts', to: 'src/core.ts' },
      { from: 'src/core.ts', to: 'src/core.ts' },
      { from: 'src/core.ts', to: 'src/util.ts' },
    ];
    expect(selectCriticalPaths(['src/core.ts', 'src/util.ts', 'src/lonely.ts'], edges)).toEqual([
      { path: 'src/core.ts', importers: 2 },
      { path: 'src/util.ts', importers: 1 },
      { path: 'src/lonely.ts', importers: 0 },
    ]);
  });

  it('returns no files when no eligible file is ranked', () => {
    expect(selectCriticalPaths(['src/styles.ts', 'test/a.ts'], [])).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Primary entry point (AC-31, AC-32, AC-33, AC-40)
// ---------------------------------------------------------------------------

/** Ranked rows from [path, rank] pairs. */
function ranks(...rows: [string, number][]) {
  return rows.map(([path, rank]) => ({ path, rank }));
}

describe('choosePrimaryEntry', () => {
  it('picks the entry-named file with the fewest folders in a monorepo, ties broken by rank', () => {
    const ranked = ranks(
      ['server/src/server.ts', 0.5],
      ['mcp/src/index.ts', 0.3],
      ['reviewer-core/src/index.ts', 0.7],
      ['server/src/modules/blast/index.ts', 0.9],
    );
    expect(choosePrimaryEntry({ ranked, eligibleRanked: [], endpointFiles: [] })).toEqual({
      rule: 'name',
      candidates: ['reviewer-core/src/index.ts', 'server/src/server.ts', 'mcp/src/index.ts', 'server/src/modules/blast/index.ts'],
    });
  });

  it('prefers fewer folders over a higher rank', () => {
    const ranked = ranks(['src/deep/main.ts', 0.9], ['app.ts', 0.1]);
    expect(choosePrimaryEntry({ ranked, eligibleRanked: [], endpointFiles: [] })?.candidates[0]).toBe('app.ts');
  });

  it('breaks a full tie by path', () => {
    const ranked = ranks(['b/index.ts', 0.5], ['a/index.ts', 0.5]);
    expect(choosePrimaryEntry({ ranked, eligibleRanked: [], endpointFiles: [] })?.candidates).toEqual(['a/index.ts', 'b/index.ts']);
  });

  it('matches only the four names with one extension', () => {
    const ranked = ranks(['src/app.module.ts', 0.9], ['src/index.d.ts', 0.8], ['src/mainframe.ts', 0.7], ['src/App.tsx', 0.6]);
    expect(choosePrimaryEntry({ ranked, eligibleRanked: [], endpointFiles: [] })).toBeNull();
  });

  it('never chooses a test file under the name rule', () => {
    const ranked = ranks(['test/index.ts', 0.9], ['src/server.test.ts', 0.8], ['e2e/main.ts', 0.7], ['src/lib/app.ts', 0.1]);
    expect(choosePrimaryEntry({ ranked, eligibleRanked: [], endpointFiles: [] })).toEqual({
      rule: 'name',
      candidates: ['src/lib/app.ts'],
    });
  });

  it('falls back to non-test files with endpoint facts, by rank, when no file has an entry name', () => {
    const ranked = ranks(['src/routes/users.ts', 0.4], ['src/routes/orders.ts', 0.8], ['test/api.it.test.ts', 0.9], ['src/core.ts', 0.95]);
    const endpointFiles = [
      { path: 'src/routes/users.ts', endpoints: ['GET /users'] },
      { path: 'test/api.it.test.ts', endpoints: ['GET /users'] },
      { path: 'src/routes/orders.ts', endpoints: ['POST /orders'] },
      { path: 'src/empty.ts', endpoints: [] },
    ];
    expect(choosePrimaryEntry({ ranked, eligibleRanked: ['src/core.ts'], endpointFiles })).toEqual({
      rule: 'endpoint',
      candidates: ['src/routes/orders.ts', 'src/routes/users.ts'],
    });
  });

  it('falls back to the allowed ranked files when no file has an entry name or endpoint facts', () => {
    const ranked = ranks(['src/core.ts', 0.9], ['src/styles.ts', 0.95], ['src/util.ts', 0.5]);
    const endpointFiles = [{ path: 'src/__tests__/api.ts', endpoints: ['GET /x'] }];
    expect(
      choosePrimaryEntry({ ranked, eligibleRanked: ['src/styles.ts', 'src/core.ts', 'test/x.ts', 'src/util.ts'], endpointFiles }),
    ).toEqual({ rule: 'rank', candidates: ['src/core.ts', 'src/util.ts'] });
  });

  it('never chooses a migration or fixture file under the rank rule', () => {
    const ranked = ranks(['migrations/0001_init.ts', 0.9], ['fixtures/user.ts', 0.8], ['src/a.ts', 0.1]);
    expect(
      choosePrimaryEntry({ ranked, eligibleRanked: ['migrations/0001_init.ts', 'fixtures/user.ts', 'src/a.ts'], endpointFiles: [] }),
    ).toEqual({ rule: 'rank', candidates: ['src/a.ts'] });
  });

  it('returns null when no rule has a candidate', () => {
    const ranked = ranks(['test/index.ts', 0.9], ['src/styles.ts', 0.5]);
    expect(choosePrimaryEntry({ ranked, eligibleRanked: ['src/styles.ts'], endpointFiles: [] })).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Guided reading path (AC-34, AC-35)
// ---------------------------------------------------------------------------

function edgesOf(map: Record<string, string[]>) {
  return Object.entries(map).flatMap(([from, tos]) => tos.map((to) => ({ from, to })));
}

describe('buildReadingPath', () => {
  it('walks breadth-first from the primary entry, taking each file\'s imports in rank order', () => {
    const rankOf = rankMap(ranks(['e.ts', 1], ['x.ts', 0.1], ['y.ts', 0.9], ['z.ts', 0.5], ['y1.ts', 0.2], ['z1.ts', 0.8], ['x1.ts', 0.95]));
    const edges = edgesOf({
      'e.ts': ['x.ts', 'y.ts', 'z.ts'],
      'y.ts': ['y1.ts'],
      'z.ts': ['z1.ts'],
      'x.ts': ['x1.ts'],
    });
    expect(buildReadingPath({ rule: 'name', candidates: ['e.ts'] }, edges, rankOf)).toEqual([
      'e.ts', 'y.ts', 'z.ts', 'x.ts', 'y1.ts', 'z1.ts', 'x1.ts',
    ]);
  });

  it('breaks rank ties among imports by path', () => {
    const rankOf = rankMap(ranks(['e.ts', 1], ['b.ts', 0.5], ['a.ts', 0.5]));
    const edges = edgesOf({ 'e.ts': ['b.ts', 'a.ts'] });
    expect(buildReadingPath({ rule: 'name', candidates: ['e.ts'] }, edges, rankOf)).toEqual(['e.ts', 'a.ts', 'b.ts']);
  });

  it('lists each file once across cycles, duplicate edges, and self-imports', () => {
    const rankOf = rankMap(ranks(['e.ts', 1], ['a.ts', 0.9], ['b.ts', 0.8]));
    const edges = edgesOf({ 'e.ts': ['a.ts', 'a.ts', 'e.ts'], 'a.ts': ['b.ts', 'e.ts'], 'b.ts': ['a.ts'] });
    expect(buildReadingPath({ rule: 'name', candidates: ['e.ts'] }, edges, rankOf)).toEqual(['e.ts', 'a.ts', 'b.ts']);
  });

  it('stops at 8 files', () => {
    const files = Array.from({ length: 12 }, (_, i) => `f${String(i).padStart(2, '0')}.ts`);
    const rankOf = rankMap(ranks(['e.ts', 1], ...files.map((f, i): [string, number] => [f, 0.9 - i * 0.01])));
    const edges = edgesOf({ 'e.ts': files });
    const path = buildReadingPath({ rule: 'name', candidates: ['e.ts'] }, edges, rankOf);
    expect(path).toEqual(['e.ts', ...files.slice(0, 7)]);
  });

  it('starts only from the primary entry when it reaches 8 files, so other index files stay out', () => {
    const chain = ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'f.ts', 'g.ts', 'h.ts', 'i.ts'];
    const rankOf = rankMap(ranks(['index.ts', 1], ['pkg/index.ts', 0.9], ['lib/index.ts', 0.8], ...chain.map((f): [string, number] => [f, 0.5])));
    const edges = edgesOf({ 'index.ts': chain });
    const path = buildReadingPath({ rule: 'name', candidates: ['index.ts', 'pkg/index.ts', 'lib/index.ts'] }, edges, rankOf);
    expect(path).toHaveLength(8);
    expect(path).not.toContain('pkg/index.ts');
    expect(path).not.toContain('lib/index.ts');
  });

  it('continues from the next candidate not yet listed when fewer than 8 files are reachable', () => {
    const rankOf = rankMap(
      ranks(['server/src/server.ts', 0.9], ['mcp/src/index.ts', 0.5], ['reviewer-core/src/index.ts', 0.7], ['server/src/app.ts', 0.6], ['mcp/src/tools.ts', 0.4], ['reviewer-core/src/run.ts', 0.3]),
    );
    const edges = edgesOf({
      'server/src/server.ts': ['server/src/app.ts', 'reviewer-core/src/index.ts'],
      'reviewer-core/src/index.ts': ['reviewer-core/src/run.ts'],
      'mcp/src/index.ts': ['mcp/src/tools.ts'],
    });
    const entry = { rule: 'name' as const, candidates: ['server/src/server.ts', 'reviewer-core/src/index.ts', 'mcp/src/index.ts'] };
    expect(buildReadingPath(entry, edges, rankOf)).toEqual([
      'server/src/server.ts',
      'reviewer-core/src/index.ts',
      'server/src/app.ts',
      'reviewer-core/src/run.ts',
      'mcp/src/index.ts',
      'mcp/src/tools.ts',
    ]);
  });

  it('stops when no candidate is left', () => {
    const rankOf = rankMap(ranks(['a.ts', 0.9], ['b.ts', 0.5]));
    expect(buildReadingPath({ rule: 'rank', candidates: ['a.ts', 'b.ts'] }, [], rankOf)).toEqual(['a.ts', 'b.ts']);
  });

  it('is empty without a primary entry', () => {
    expect(buildReadingPath(null, [], new Map())).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Model reasons (AC-37, AC-38, decision 6, Q2 (a))
// ---------------------------------------------------------------------------

describe('attachReasons', () => {
  const listed = ['src/server.ts', 'src/app.ts', 'src/db.ts'];

  it('keeps the system files and order when the model returns them in another order', () => {
    const reasons = [
      { path: 'src/db.ts', reason: 'Opens the pool.' },
      { path: 'src/server.ts', reason: 'Starts the API.' },
      { path: 'src/app.ts', reason: 'Builds the app.' },
    ];
    expect(attachReasons(listed, reasons)).toEqual([
      { path: 'src/server.ts', reason: 'Starts the API.' },
      { path: 'src/app.ts', reason: 'Builds the app.' },
      { path: 'src/db.ts', reason: 'Opens the pool.' },
    ]);
  });

  it('drops reasons for paths the system did not list', () => {
    const reasons = [
      { path: 'src/secret.ts', reason: 'Not listed.' },
      { path: 'src/app.ts', reason: 'Builds the app.' },
    ];
    const result = attachReasons(listed, reasons);
    expect(result.map((r) => r.path)).toEqual(listed);
    expect(result.find((r) => r.reason === 'Not listed.')).toBeUndefined();
  });

  it('keeps the first reason when the model repeats a path', () => {
    const reasons = [
      { path: 'src/app.ts', reason: 'First.' },
      { path: 'src/app.ts', reason: 'Second.' },
    ];
    expect(attachReasons(['src/app.ts'], reasons)).toEqual([{ path: 'src/app.ts', reason: 'First.' }]);
  });

  it('shows a listed file without a reason when the model gives none', () => {
    expect(attachReasons(listed, [{ path: 'src/app.ts', reason: 'Builds the app.' }])).toEqual([
      { path: 'src/server.ts', reason: null },
      { path: 'src/app.ts', reason: 'Builds the app.' },
      { path: 'src/db.ts', reason: null },
    ]);
  });

  it('matches the model path after trimming spaces, and only exactly', () => {
    const reasons = [
      { path: '  src/app.ts ', reason: 'Builds the app.' },
      { path: './src/db.ts', reason: 'Not an exact path.' },
      { path: 'SRC/SERVER.TS', reason: 'Wrong case.' },
    ];
    expect(attachReasons(listed, reasons)).toEqual([
      { path: 'src/server.ts', reason: null },
      { path: 'src/app.ts', reason: 'Builds the app.' },
      { path: 'src/db.ts', reason: null },
    ]);
  });

  it('ignores a blank reason, so the file keeps a later reason or none', () => {
    const reasons = [
      { path: 'src/app.ts', reason: '   ' },
      { path: 'src/app.ts', reason: 'Builds the app.' },
      { path: 'src/db.ts', reason: ' ' },
    ];
    expect(attachReasons(['src/app.ts', 'src/db.ts'], reasons)).toEqual([
      { path: 'src/app.ts', reason: 'Builds the app.' },
      { path: 'src/db.ts', reason: null },
    ]);
  });

  it('is empty when no file is listed', () => {
    expect(attachReasons([], [{ path: 'src/app.ts', reason: 'x' }])).toEqual([]);
  });
});
