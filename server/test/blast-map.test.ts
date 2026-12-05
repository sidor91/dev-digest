import { describe, it, expect } from 'vitest';
import { BlastRadius } from '@devdigest/shared';
import { mapBlastRadius } from '../src/modules/blast/domain/blast-map.js';

describe('mapBlastRadius: grouping callers under changed symbols', () => {
  const result = {
    changedSymbols: [
      { file: 'src/rate.ts', name: 'rateLimit', kind: 'function' },
      { file: 'src/util.ts', name: 'unusedHelper', kind: 'function' },
    ],
    callers: [
      { file: 'src/routes/public.ts', symbol: 'publicRouter', viaSymbol: 'rateLimit', line: 23, rank: 0.5 },
      { file: 'src/routes/admin.ts', symbol: 'adminRouter', viaSymbol: 'rateLimit', line: 7, rank: 0.5 },
    ],
    factsByFile: {},
  };

  it('lists every changed symbol but puts only symbols with callers in downstream', () => {
    const out = mapBlastRadius(result);

    expect(out.changed_symbols).toEqual([
      { name: 'rateLimit', file: 'src/rate.ts', kind: 'function' },
      { name: 'unusedHelper', file: 'src/util.ts', kind: 'function' },
    ]);
    expect(out.downstream).toHaveLength(1);
    expect(out.downstream[0]?.symbol).toBe('rateLimit');
    expect(out.downstream.map((d) => d.symbol)).not.toContain('unusedHelper');
  });

  it('carries the enclosing symbol as name, plus file and line, on each caller row', () => {
    const out = mapBlastRadius(result);

    expect(out.downstream[0]?.callers).toHaveLength(2);
    expect(out.downstream[0]?.callers).toEqual(
      expect.arrayContaining([
        { name: 'publicRouter', file: 'src/routes/public.ts', line: 23 },
        { name: 'adminRouter', file: 'src/routes/admin.ts', line: 7 },
      ]),
    );
  });

  it('produces output that parses as the shared BlastRadius contract', () => {
    expect(BlastRadius.safeParse(mapBlastRadius(result)).success).toBe(true);
  });
});

describe('mapBlastRadius: callers in the changed symbol own declaring file', () => {
  const result = {
    changedSymbols: [
      { file: 'src/rate.ts', name: 'rateLimit', kind: 'function' },
      { file: 'src/api.ts', name: 'handler', kind: 'function' },
      { file: 'src/solo.ts', name: 'soloHelper', kind: 'function' },
    ],
    callers: [
      // own declaring file of rateLimit: dropped
      { file: 'src/rate.ts', symbol: 'rateLimitInternal', viaSymbol: 'rateLimit', line: 4, rank: 0.5 },
      // another file the PR also changes (declares handler): kept
      { file: 'src/api.ts', symbol: 'handler', viaSymbol: 'rateLimit', line: 12, rank: 0.5 },
      // the only caller of soloHelper is in its own declaring file: dropped
      { file: 'src/solo.ts', symbol: 'soloCaller', viaSymbol: 'soloHelper', line: 9, rank: 0.5 },
    ],
    factsByFile: {},
  };

  it('drops own-file callers but keeps callers from other changed files', () => {
    const out = mapBlastRadius(result);
    const rateLimit = out.downstream.find((d) => d.symbol === 'rateLimit');

    expect(rateLimit?.callers).toEqual([{ name: 'handler', file: 'src/api.ts', line: 12 }]);
  });

  it('omits a symbol from downstream when only own-file callers remain, but keeps it in changed_symbols', () => {
    const out = mapBlastRadius(result);

    expect(out.downstream.map((d) => d.symbol)).not.toContain('soloHelper');
    expect(out.changed_symbols.map((s) => s.name)).toContain('soloHelper');
  });
});

describe('mapBlastRadius: endpoints and crons from caller files', () => {
  const result = {
    changedSymbols: [
      { file: 'src/rate.ts', name: 'rateLimit', kind: 'function' },
      { file: 'src/quota.ts', name: 'checkQuota', kind: 'function' },
    ],
    callers: [
      // two caller rows in the same file: the endpoints must appear once
      { file: 'src/routes/public.ts', symbol: 'listItems', viaSymbol: 'rateLimit', line: 10, rank: 0.9 },
      { file: 'src/routes/public.ts', symbol: 'createItem', viaSymbol: 'rateLimit', line: 20, rank: 0.8 },
      { file: 'src/jobs/reset.ts', symbol: 'resetBuckets', viaSymbol: 'rateLimit', line: 5, rank: 0.7 },
      // own declaring file: dropped, so its facts must not be added
      { file: 'src/rate.ts', symbol: 'rateLimitInternal', viaSymbol: 'rateLimit', line: 4, rank: 0.6 },
      // second symbol whose caller file is also src/routes/public.ts
      { file: 'src/routes/public.ts', symbol: 'listItems', viaSymbol: 'checkQuota', line: 11, rank: 0.4 },
    ],
    factsByFile: {
      'src/routes/public.ts': { endpoints: ['GET /api/public/items', 'POST /api/public/items'], crons: [] },
      'src/jobs/reset.ts': { endpoints: [], crons: ['reset-rate-buckets (hourly)'] },
      'src/rate.ts': { endpoints: ['GET /internal/rate'], crons: ['rate-cron'] },
    },
  };

  it('collects each symbol endpoints and crons from its caller files, deduplicated', () => {
    const rateLimit = mapBlastRadius(result).downstream.find((d) => d.symbol === 'rateLimit');

    expect([...(rateLimit?.endpoints_affected ?? [])].sort()).toEqual([
      'GET /api/public/items',
      'POST /api/public/items',
    ]);
    expect(rateLimit?.crons_affected).toEqual(['reset-rate-buckets (hourly)']);
  });

  it('does not add facts of the symbol own declaring file whose own-file caller was dropped', () => {
    const rateLimit = mapBlastRadius(result).downstream.find((d) => d.symbol === 'rateLimit');

    expect(rateLimit?.endpoints_affected).not.toContain('GET /internal/rate');
    expect(rateLimit?.crons_affected).not.toContain('rate-cron');
  });

  it('lets two symbols that share a caller file each list the same endpoints', () => {
    const checkQuota = mapBlastRadius(result).downstream.find((d) => d.symbol === 'checkQuota');

    expect([...(checkQuota?.endpoints_affected ?? [])].sort()).toEqual([
      'GET /api/public/items',
      'POST /api/public/items',
    ]);
    expect(checkQuota?.crons_affected).toEqual([]);
  });
});

describe('mapBlastRadius: callers in test files', () => {
  const result = {
    changedSymbols: [{ file: 'src/rate.ts', name: 'rateLimit', kind: 'function' }],
    callers: [
      { file: 'src/routes/public.ts', symbol: 'listItems', viaSymbol: 'rateLimit', line: 10, rank: 0.9 },
      { file: 'server/test/repos.it.test.ts', symbol: 'listPullsTest', viaSymbol: 'rateLimit', line: 30, rank: 0.8 },
      { file: 'src/__tests__/rate-helper.ts', symbol: 'helperCase', viaSymbol: 'rateLimit', line: 6, rank: 0.7 },
      { file: 'src/foo.spec.ts', symbol: 'fooSpec', viaSymbol: 'rateLimit', line: 3, rank: 0.6 },
    ],
    factsByFile: {
      'src/routes/public.ts': { endpoints: ['GET /api/public/items'], crons: ['reset-rate-buckets (hourly)'] },
      // app.inject calls in tests are recorded as endpoints by the indexer
      'server/test/repos.it.test.ts': { endpoints: ['GET /repos/${repoId}/pulls'], crons: ['test-cron'] },
      'src/__tests__/rate-helper.ts': { endpoints: ['POST /helper/endpoint'], crons: [] },
      'src/foo.spec.ts': { endpoints: ['GET /spec/endpoint'], crons: ['spec-cron'] },
    },
  };

  it('keeps test-file callers as rows but takes endpoints and crons only from non-test files', () => {
    const out = mapBlastRadius(result);
    const rateLimit = out.downstream.find((d) => d.symbol === 'rateLimit');

    expect(rateLimit?.callers.map((c) => c.file)).toEqual([
      'src/routes/public.ts',
      'server/test/repos.it.test.ts',
      'src/__tests__/rate-helper.ts',
      'src/foo.spec.ts',
    ]);
    expect(rateLimit?.endpoints_affected).toEqual(['GET /api/public/items']);
    expect(rateLimit?.crons_affected).toEqual(['reset-rate-buckets (hourly)']);
    expect(out.summary).toBe('1 symbol · 4 callers · 1 endpoint · 1 cron');
  });
});

describe('mapBlastRadius: ordering by rank', () => {
  const result = {
    changedSymbols: [
      { file: 'src/alpha.ts', name: 'alpha', kind: 'function' },
      { file: 'src/beta.ts', name: 'beta', kind: 'function' },
    ],
    // Deliberately unsorted; alpha's callers come first in the input.
    callers: [
      { file: 'src/routes/low.ts', symbol: 'lowCaller', viaSymbol: 'alpha', line: 1, rank: 0.2 },
      { file: 'src/routes/high.ts', symbol: 'highCaller', viaSymbol: 'alpha', line: 2, rank: 0.9 },
      { file: 'src/routes/mid.ts', symbol: 'midCaller', viaSymbol: 'alpha', line: 3, rank: 0.5 },
      { file: 'src/routes/top.ts', symbol: 'topCaller', viaSymbol: 'beta', line: 4, rank: 0.95 },
    ],
    factsByFile: {},
  };

  it('orders callers within a symbol by rank, highest first', () => {
    const out = mapBlastRadius(result);
    const alpha = out.downstream.find((d) => d.symbol === 'alpha');

    expect(alpha?.callers.map((c) => c.file)).toEqual([
      'src/routes/high.ts',
      'src/routes/mid.ts',
      'src/routes/low.ts',
    ]);
  });

  it('orders downstream entries by their highest caller rank, highest first', () => {
    const out = mapBlastRadius(result);

    expect(out.downstream.map((d) => d.symbol)).toEqual(['beta', 'alpha']);
  });
});

describe('mapBlastRadius: fallback path without factsByFile', () => {
  // The facade's ripgrep fallback returns no factsByFile key at all and every rank is 0.
  const result = {
    changedSymbols: [
      { file: 'src/rate.ts', name: 'rateLimit', kind: 'function' },
      { file: 'src/quota.ts', name: 'checkQuota', kind: 'function' },
    ],
    callers: [
      { file: 'src/routes/public.ts', symbol: 'listItems', viaSymbol: 'rateLimit', line: 10, rank: 0 },
      { file: 'src/jobs/reset.ts', symbol: 'resetBuckets', viaSymbol: 'rateLimit', line: 5, rank: 0 },
      { file: 'src/routes/admin.ts', symbol: 'adminRouter', viaSymbol: 'checkQuota', line: 7, rank: 0 },
    ],
  };

  it('still lists the callers but leaves every endpoint and cron list empty', () => {
    const out = mapBlastRadius(result);

    expect(out.downstream.map((d) => d.symbol).sort()).toEqual(['checkQuota', 'rateLimit']);
    const rateLimit = out.downstream.find((d) => d.symbol === 'rateLimit');
    expect(rateLimit?.callers).toEqual([
      { name: 'listItems', file: 'src/routes/public.ts', line: 10 },
      { name: 'resetBuckets', file: 'src/jobs/reset.ts', line: 5 },
    ]);
    expect(out.downstream.find((d) => d.symbol === 'checkQuota')?.callers).toEqual([
      { name: 'adminRouter', file: 'src/routes/admin.ts', line: 7 },
    ]);
    for (const entry of out.downstream) {
      expect(entry.endpoints_affected).toEqual([]);
      expect(entry.crons_affected).toEqual([]);
    }
  });

  it('reports 0 endpoints and 0 crons in the summary and still parses as BlastRadius', () => {
    const out = mapBlastRadius(result);

    expect(out.summary).toBe('2 symbols · 3 callers · 0 endpoints · 0 crons');
    expect(BlastRadius.safeParse(out).success).toBe(true);
  });
});

describe('mapBlastRadius: summary line', () => {
  it('counts all changed symbols, kept callers, and unique endpoints and crons across symbols', () => {
    const out = mapBlastRadius({
      changedSymbols: [
        { file: 'src/rate.ts', name: 'rateLimit', kind: 'function' },
        { file: 'src/quota.ts', name: 'checkQuota', kind: 'function' },
        { file: 'src/util.ts', name: 'unusedHelper', kind: 'function' },
      ],
      callers: [
        { file: 'src/routes/public.ts', symbol: 'listItems', viaSymbol: 'rateLimit', line: 10, rank: 0.9 },
        { file: 'src/routes/admin.ts', symbol: 'adminRouter', viaSymbol: 'rateLimit', line: 7, rank: 0.8 },
        // own declaring file: dropped, so neither the caller nor its facts count
        { file: 'src/rate.ts', symbol: 'rateLimitInternal', viaSymbol: 'rateLimit', line: 4, rank: 0.7 },
        // same endpoint file as rateLimit's caller: the endpoint counts once
        { file: 'src/routes/public.ts', symbol: 'listItems', viaSymbol: 'checkQuota', line: 11, rank: 0.6 },
        { file: 'src/jobs/reset.ts', symbol: 'resetBuckets', viaSymbol: 'checkQuota', line: 5, rank: 0.5 },
      ],
      factsByFile: {
        'src/routes/public.ts': { endpoints: ['GET /api/public/items'], crons: [] },
        'src/routes/admin.ts': { endpoints: ['GET /api/admin'], crons: [] },
        'src/jobs/reset.ts': { endpoints: [], crons: ['reset-rate-buckets (hourly)'] },
        'src/rate.ts': { endpoints: ['GET /internal/rate'], crons: ['rate-cron'] },
      },
    });

    expect(out.summary).toBe('3 symbols · 4 callers · 2 endpoints · 1 cron');
    expect(out.downstream.reduce((n, d) => n + d.callers.length, 0)).toBe(4);
  });

  it('uses singular nouns when a count is exactly 1 and plural for 0', () => {
    const out = mapBlastRadius({
      changedSymbols: [{ file: 'src/rate.ts', name: 'rateLimit', kind: 'function' }],
      callers: [{ file: 'src/routes/public.ts', symbol: 'listItems', viaSymbol: 'rateLimit', line: 10, rank: 0.9 }],
      factsByFile: { 'src/routes/public.ts': { endpoints: ['GET /api/public/items'], crons: [] } },
    });

    expect(out.summary).toBe('1 symbol · 1 caller · 1 endpoint · 0 crons');
  });

  it('reports zero callers, endpoints and crons when nothing is downstream', () => {
    const out = mapBlastRadius({
      changedSymbols: [
        { file: 'src/rate.ts', name: 'rateLimit', kind: 'function' },
        { file: 'src/util.ts', name: 'unusedHelper', kind: 'function' },
      ],
      callers: [],
      factsByFile: {},
    });

    expect(out.summary).toBe('2 symbols · 0 callers · 0 endpoints · 0 crons');
  });
});
