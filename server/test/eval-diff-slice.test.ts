import { describe, it, expect } from 'vitest';
import { parseUnifiedDiff } from '../src/adapters/git/diff-parser.js';
import { sliceFileDiff } from '../src/modules/eval/domain/diff-slice.js';

const section = (oldPath: string, newPath: string, body: string[]) =>
  [`diff --git a/${oldPath} b/${newPath}`, `--- a/${oldPath}`, `+++ b/${newPath}`, ...body].join('\n');

const A = section('src/a.ts', 'src/a.ts', ['@@ -1,1 +1,2 @@', ' a', '+b']);
const A_TSX = section('src/a.tsx', 'src/a.tsx', ['@@ -3,1 +3,1 @@', '-x', '+y']);
const RENAMED = section('src/old.ts', 'src/new.ts', ['@@ -7,1 +7,1 @@', '-p', '+q']);
const DELETED = [
  'diff --git a/src/gone.ts b/src/gone.ts',
  'deleted file mode 100644',
  '--- a/src/gone.ts',
  '+++ /dev/null',
  '@@ -1,1 +0,0 @@',
  '-z',
].join('\n');
const LAST = section('lib/last.ts', 'lib/last.ts', ['@@ -1,0 +1,1 @@', '+tail']);

/** Five files; the raw diff ends with a newline, as `git diff` output does. */
const RAW = `${[A, A_TSX, RENAMED, DELETED, LAST].join('\n')}\n`;

describe('sliceFileDiff: the exact-path part of a raw diff', () => {
  it('returns the section of a file in the middle of the diff, as it appears there', () => {
    // The slice is the file's header and hunks, up to the next file's header.
    expect(sliceFileDiff(RAW, 'src/a.ts')).toBe(A);
  });

  it('returns the last section with the diff\'s trailing newline', () => {
    // The last file's slice runs to the end of the raw diff.
    expect(sliceFileDiff(RAW, 'lib/last.ts')).toBe(`${LAST}\n`);
  });

  it('finds a renamed file by its new path only', () => {
    // A renamed file is found under the path the diff parser gives it.
    expect([sliceFileDiff(RAW, 'src/new.ts'), sliceFileDiff(RAW, 'src/old.ts')]).toEqual([RENAMED, null]);
  });

  it.each([
    ['a path that is a suffix of a diff path', 'a.ts'],
    ['a path that is a prefix of a diff path', 'src/a.t'],
    ['a path that differs in letter case', 'SRC/A.TS'],
    ['a deleted file, which the diff parser leaves out', 'src/gone.ts'],
    ['a path that is not in the diff', 'src/none.ts'],
  ])('returns null for %s', (_label, path) => {
    // Only an exact match of the parsed new path selects a section.
    expect(sliceFileDiff(RAW, path)).toBeNull();
  });

  it('returns a slice that parses to exactly that one file', () => {
    const parsed = parseUnifiedDiff(sliceFileDiff(RAW, 'src/a.tsx') ?? '');
    // The slice holds one file, with the path and hunk it has in the whole diff.
    expect(parsed.files.map((file) => [file.path, file.hunks.length])).toEqual([['src/a.tsx', 1]]);
  });

  it('slices a diff without "diff --git" headers as one section', () => {
    const plain = ['--- a/x.ts', '+++ b/x.ts', '@@ -1 +1 @@', '-a', '+b'].join('\n');
    // A single-file diff with only ---/+++ headers is its own slice.
    expect(sliceFileDiff(plain, 'x.ts')).toBe(plain);
  });

  it('returns null for an empty diff', () => {
    // An empty diff has no file to slice.
    expect(sliceFileDiff('', 'src/a.ts')).toBeNull();
  });
});
