import { describe, it, expect } from 'vitest';
import {
  FIRST_TASK_LIMIT,
  FIRST_TASK_TEXT_CHARS,
  SCAN_MAX_FILE_BYTES,
  SCAN_MAX_FILES,
  SCAN_MAX_TOTAL_BYTES,
} from '../src/modules/onboarding/domain/limits.js';
import {
  pickFirstTasks,
  scanMarkers,
  selectScanFiles,
  type MarkerHit,
} from '../src/modules/onboarding/domain/first-tasks.js';
import type { TreeFile } from '../src/modules/onboarding/domain/run-files.js';

// ---------------------------------------------------------------------------
// Scan files (AC-47, Non-functional scan limits)
// ---------------------------------------------------------------------------

describe('selectScanFiles', () => {
  const small = (path: string): TreeFile => ({ path, bytes: 1000 });

  it('takes indexed non-test files present in the tree, in rank order', () => {
    const ranked = ['src/a.ts', 'src/a.test.ts', 'test/helpers.ts', 'src/gone.ts', 'src/b.ts', 'src/a.ts'];
    const tree = [small('src/b.ts'), small('src/a.ts'), small('src/a.test.ts'), small('test/helpers.ts'), small('README.md')];
    expect(selectScanFiles(ranked, tree)).toEqual(['src/a.ts', 'src/b.ts']);
  });

  it('skips files over the per-file limit and continues', () => {
    const tree = [
      { path: 'big.ts', bytes: SCAN_MAX_FILE_BYTES + 1 },
      { path: 'edge.ts', bytes: SCAN_MAX_FILE_BYTES },
      small('next.ts'),
    ];
    expect(selectScanFiles(['big.ts', 'edge.ts', 'next.ts'], tree)).toEqual(['edge.ts', 'next.ts']);
  });

  it('stops at the file count limit', () => {
    const paths = Array.from({ length: SCAN_MAX_FILES + 5 }, (_, i) => `src/f${i}.ts`);
    const selected = selectScanFiles(paths, paths.map(small));
    expect(selected).toHaveLength(SCAN_MAX_FILES);
    expect(selected.at(-1)).toBe(`src/f${SCAN_MAX_FILES - 1}.ts`);
  });

  it('stops before the total byte limit is passed', () => {
    const perFile = SCAN_MAX_FILE_BYTES; // 256 KiB: 32 files make exactly 8 MiB
    const paths = Array.from({ length: 40 }, (_, i) => `src/f${i}.ts`);
    const tree = paths.map((path) => ({ path, bytes: perFile }));
    const selected = selectScanFiles(paths, tree);
    expect(selected).toHaveLength(SCAN_MAX_TOTAL_BYTES / perFile);
    expect(selected.at(-1)).toBe('src/f31.ts');
  });
});

// ---------------------------------------------------------------------------
// Marker scan (AC-47)
// ---------------------------------------------------------------------------

describe('scanMarkers', () => {
  it('lists upper-case TODO and FIXME lines with 1-based line and text from the marker on', () => {
    const text = [
      'import x from "y";',
      '// TODO: handle retries   ',
      'const a = 1; /* FIXME(ana) wrong unit */',
      '// todo lower case is ignored',
      '// Todo mixed case is ignored',
      '// TODOS and MY_TODO and FIXMEs are other words',
    ].join('\r\n');
    expect(scanMarkers('src/a.ts', text)).toEqual([
      { path: 'src/a.ts', line: 2, marker: 'TODO', text: 'TODO: handle retries' },
      { path: 'src/a.ts', line: 3, marker: 'FIXME', text: 'FIXME(ana) wrong unit */' },
    ]);
  });

  it('lists a TODO inside a string literal', () => {
    expect(scanMarkers('src/b.ts', "const label = 'TODO list';")).toEqual([
      { path: 'src/b.ts', line: 1, marker: 'TODO', text: "TODO list';" },
    ]);
  });

  it('takes the first marker of a line once', () => {
    expect(scanMarkers('a.ts', '// FIXME later, TODO now')).toEqual([
      { path: 'a.ts', line: 1, marker: 'FIXME', text: 'FIXME later, TODO now' },
    ]);
  });

  it('cuts a long line to 200 characters without splitting a character', () => {
    const [hit] = scanMarkers('a.ts', `// TODO ${'x'.repeat(500)}`);
    expect(hit!.text).toHaveLength(FIRST_TASK_TEXT_CHARS);
    expect(hit!.text.startsWith('TODO xxx')).toBe(true);

    const emoji = '\u{1F600}';
    const [astral] = scanMarkers('a.ts', `TODO ${'y'.repeat(FIRST_TASK_TEXT_CHARS - 6)}${emoji}${emoji}`);
    expect(Array.from(astral!.text)).toHaveLength(FIRST_TASK_TEXT_CHARS);
    expect(astral!.text.endsWith(emoji)).toBe(true);
  });

  it('finds nothing in text without markers', () => {
    expect(scanMarkers('a.ts', 'const todo = []\n')).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// First tasks order and limit (AC-48)
// ---------------------------------------------------------------------------

describe('pickFirstTasks', () => {
  const hit = (path: string, line: number): MarkerHit => ({ path, line, marker: 'TODO', text: `TODO ${path}:${line}` });

  it('orders by file rank descending, then line, then path for equal ranks; unranked last', () => {
    const rankOf = new Map([
      ['low.ts', 0.1],
      ['high.ts', 0.9],
      ['b-same.ts', 0.5],
      ['a-same.ts', 0.5],
    ]);
    const picked = pickFirstTasks(
      [hit('low.ts', 1), hit('unranked.ts', 1), hit('high.ts', 30), hit('b-same.ts', 2), hit('high.ts', 4), hit('a-same.ts', 9)],
      rankOf,
    );
    expect(picked.map((task) => `${task.path}:${task.line}`)).toEqual([
      'high.ts:4',
      'high.ts:30',
      'a-same.ts:9',
      'b-same.ts:2',
      'low.ts:1',
      'unranked.ts:1',
    ]);
  });

  it('keeps at most 10 tasks', () => {
    const hits = Array.from({ length: 15 }, (_, i) => hit('a.ts', 15 - i));
    const picked = pickFirstTasks(hits, new Map([['a.ts', 1]]));
    expect(picked).toHaveLength(FIRST_TASK_LIMIT);
    expect(picked.map((task) => task.line)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });
});
