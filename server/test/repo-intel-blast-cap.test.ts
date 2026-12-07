import { describe, it, expect } from 'vitest';
import { RepoIntelService } from '../src/modules/repo-intel/service.js';
import { MAX_CALLERS_PER_SYMBOL } from '../src/modules/repo-intel/constants.js';
import type { IndexState } from '../src/modules/repo-intel/types.js';
import type {
  FullSymbolRow,
  ResolvedCallerRow,
} from '../src/modules/repo-intel/repository.js';

/**
 * Blast radius caps callers per changed symbol (ticket 01), not over the whole
 * rank-sorted list. Unit test: no Postgres; the facade's repository is stubbed
 * with a `full` index, decl rows for the changed files and resolved callers.
 */

const CHANGED_FILE = 'src/changed.ts';

function declRow(name: string): FullSymbolRow {
  return {
    path: CHANGED_FILE,
    name,
    kind: 'function',
    line: 1,
    endLine: 10,
    exported: true,
    signature: null,
  };
}

function buildBlastService(opts: {
  declNames: string[];
  callers: ResolvedCallerRow[];
}): RepoIntelService {
  const container = {
    config: { repoIntelEnabled: true },
    db: {} as never,
  } as never;
  const svc = new RepoIntelService(container);
  const fullState = {
    repoId: 'r1',
    status: 'full',
    filesIndexed: 1,
    filesSkipped: 0,
    lastIndexedSha: 'abc',
    indexerVersion: 2,
    updatedAt: new Date(),
  } as unknown as IndexState;
  (svc as unknown as { repo: Record<string, unknown> }).repo = {
    tryGetIndexState: async () => fullState,
    // Decl rows for the changed file; no enclosing-symbol rows for caller files.
    getSymbolRows: async (_repoId: string, paths: string[]) =>
      paths.includes(CHANGED_FILE) ? opts.declNames.map(declRow) : [],
    getResolvedCallers: async () => opts.callers,
    getFileFacts: async () => [],
  };
  return svc;
}

describe('RepoIntel facade: blast caller cap per changed symbol', () => {
  it('keeps both callers of a low-ranked symbol when another symbol has more callers than the cap', async () => {
    const aCallers: ResolvedCallerRow[] = Array.from(
      { length: MAX_CALLERS_PER_SYMBOL + 5 },
      (_, i) => ({ fromPath: `src/a-caller-${i}.ts`, toSymbol: 'A', line: 5, rank: 1000 - i }),
    );
    const bCallers: ResolvedCallerRow[] = [
      { fromPath: 'src/b-caller-0.ts', toSymbol: 'B', line: 5, rank: 2 },
      { fromPath: 'src/b-caller-1.ts', toSymbol: 'B', line: 5, rank: 1 },
    ];
    const svc = buildBlastService({
      declNames: ['A', 'B'],
      callers: [...aCallers, ...bCallers],
    });

    const blast = await svc.getBlastRadius('r1', [CHANGED_FILE]);

    const viaB = blast.callers.filter((c) => c.viaSymbol === 'B').map((c) => c.file).sort();
    expect(viaB).toEqual(['src/b-caller-0.ts', 'src/b-caller-1.ts']);
  });

  it('caps each changed symbol on its own and keeps the highest-ranked callers of the capped one', async () => {
    const total = MAX_CALLERS_PER_SYMBOL + 5;
    // Caller i has rank `1000 - i`, so the top-ranked callers are the lowest indexes.
    const aInRankOrder: ResolvedCallerRow[] = Array.from({ length: total }, (_, i) => ({
      fromPath: `src/a-caller-${i}.ts`,
      toSymbol: 'A',
      line: 5,
      rank: 1000 - i,
    }));
    // Feed A's callers to the stub lowest-rank first so the cap cannot rely on input order.
    const aShuffled = [...aInRankOrder].reverse();
    const bCallers: ResolvedCallerRow[] = [
      { fromPath: 'src/b-caller-0.ts', toSymbol: 'B', line: 5, rank: 2 },
      { fromPath: 'src/b-caller-1.ts', toSymbol: 'B', line: 5, rank: 1 },
    ];
    const svc = buildBlastService({
      declNames: ['A', 'B'],
      callers: [...aShuffled, ...bCallers],
    });

    const blast = await svc.getBlastRadius('r1', [CHANGED_FILE]);

    const viaA = blast.callers.filter((c) => c.viaSymbol === 'A').map((c) => c.file).sort();
    const expectedTopA = aInRankOrder
      .slice(0, MAX_CALLERS_PER_SYMBOL)
      .map((c) => c.fromPath)
      .sort();
    expect(viaA).toHaveLength(MAX_CALLERS_PER_SYMBOL);
    expect(viaA).toEqual(expectedTopA);

    // A's cap is not shared with B.
    const viaB = blast.callers.filter((c) => c.viaSymbol === 'B').map((c) => c.file).sort();
    expect(viaB).toEqual(['src/b-caller-0.ts', 'src/b-caller-1.ts']);
  });
});
