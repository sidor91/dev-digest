import { createHash } from 'node:crypto';
import { describe, it, expect, vi } from 'vitest';
import {
  assignDatasetNumber,
  canonicalCaseSet,
  datasetFingerprint,
  datasetLabel,
  type DatasetCaseContent,
  type DatasetExpectation,
} from '../src/modules/eval/domain/dataset-version.js';

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

const secretExpectation: DatasetExpectation = {
  kind: 'must_find',
  file: 'src/config.ts',
  start_line: 3,
  end_line: 4,
  severity: 'CRITICAL',
  category: 'security',
  title: 'Hard-coded key',
};

const styleExpectation: DatasetExpectation = { kind: 'must_not_flag', file: 'src/config.ts', start_line: 9, end_line: 9 };

function caseContent(overrides: Partial<DatasetCaseContent> = {}): DatasetCaseContent {
  return {
    input_diff: 'diff --git a/src/config.ts b/src/config.ts\n@@ -1,2 +1,4 @@\n+const key = "sk-fake";\n',
    pr_title: 'Add config',
    pr_description: 'Adds the config file.',
    expectations: [secretExpectation, styleExpectation],
    expect_no_findings: false,
    ...overrides,
  };
}

const quietCase = caseContent({
  input_diff: 'diff --git a/README.md b/README.md\n@@ -1 +1,2 @@\n+Docs only.\n',
  pr_title: 'Docs',
  pr_description: '',
  expectations: [],
  expect_no_findings: true,
});

const baseline = datasetFingerprint([caseContent(), quietCase], sha256);

describe('datasetFingerprint: computed from the content of the copied cases (AC-45)', () => {
  it.each<[string, DatasetCaseContent[]]>([
    ['the same cases rebuilt as new objects', [caseContent(), { ...quietCase }]],
    ['the cases in another order', [quietCase, caseContent()]],
    ['the expectations of a case in another order', [caseContent({ expectations: [styleExpectation, secretExpectation] }), quietCase]],
    [
      'extra fields such as name, notes and id that are not case content',
      [{ ...caseContent(), name: 'Renamed', notes: 'edited', id: 'c-1' } as DatasetCaseContent, quietCase],
    ],
    [
      'display fields that are missing instead of null',
      [caseContent({ expectations: [secretExpectation, { ...styleExpectation, severity: null, category: null, title: null }] }), quietCase],
    ],
  ])('keeps the fingerprint for %s', (_name, cases) => {
    // Runs over cases with identical content get the same fingerprint.
    expect(datasetFingerprint(cases, sha256)).toBe(baseline);
  });

  it.each<[string, DatasetCaseContent[]]>([
    ['a changed diff', [caseContent({ input_diff: caseContent().input_diff + '+// more\n' }), quietCase]],
    ['a changed PR title', [caseContent({ pr_title: 'Add config file' }), quietCase]],
    ['a changed PR description', [caseContent({ pr_description: 'Adds it.' }), quietCase]],
    [
      'PR meta text moved between title and description',
      [caseContent({ pr_title: 'Add configAdds', pr_description: ' the config file.' }), quietCase],
    ],
    ['a changed expectation kind', [caseContent({ expectations: [{ ...secretExpectation, kind: 'must_not_flag' }, styleExpectation] }), quietCase]],
    ['a changed expectation file', [caseContent({ expectations: [{ ...secretExpectation, file: 'src/other.ts' }, styleExpectation] }), quietCase]],
    ['a changed expectation start line', [caseContent({ expectations: [{ ...secretExpectation, start_line: 2 }, styleExpectation] }), quietCase]],
    ['a changed expectation end line', [caseContent({ expectations: [{ ...secretExpectation, end_line: 5 }, styleExpectation] }), quietCase]],
    ['a changed expectation title', [caseContent({ expectations: [{ ...secretExpectation, title: 'Key' }, styleExpectation] }), quietCase]],
    ['an added expectation', [caseContent({ expectations: [secretExpectation, styleExpectation, { ...styleExpectation, start_line: 1, end_line: 1 }] }), quietCase]],
    ['a removed expectation', [caseContent({ expectations: [secretExpectation] }), quietCase]],
    ['a flipped "Expect no findings" switch', [caseContent(), { ...quietCase, expect_no_findings: false }]],
    ['an added case', [caseContent(), quietCase, caseContent({ pr_title: 'Third' })]],
    ['an added case with the same content as another', [caseContent(), quietCase, quietCase]],
    ['a removed case', [caseContent()]],
  ])('changes the fingerprint for %s', (_name, cases) => {
    // A content change, or an added or removed case, gives a different fingerprint.
    expect(datasetFingerprint(cases, sha256)).not.toBe(baseline);
  });
});

describe('datasetFingerprint: the hash is injected', () => {
  it('returns the injected hash of the canonical content unchanged', () => {
    const hash = vi.fn((_text: string) => 'ABC123def');
    const cases = [caseContent(), quietCase];
    const fingerprint = datasetFingerprint(cases, hash);
    // The domain hashes through the given function once, over the canonical case-set content.
    expect(hash.mock.calls).toEqual([[canonicalCaseSet(cases)]]);
    // The fingerprint is the hash output as is.
    expect(fingerprint).toBe('ABC123def');
  });
});

describe('assignDatasetNumber: per-agent numbers starting at 1 (AC-45)', () => {
  it('gives number 1 to the first fingerprint of an agent', () => {
    // An agent with no known dataset versions starts at 1, and the pair must be stored.
    expect(assignDatasetNumber('f1', [])).toEqual({ version: { number: 1, fingerprint: 'f1' }, is_new: true });
  });

  it('keeps the number a fingerprint had before', () => {
    const known = [
      { number: 1, fingerprint: 'f1' },
      { number: 2, fingerprint: 'f2' },
      { number: 3, fingerprint: 'f3' },
    ];
    // A fingerprint the agent ran before keeps its number, even when later numbers exist.
    expect(assignDatasetNumber('f2', known)).toEqual({ version: { number: 2, fingerprint: 'f2' }, is_new: false });
  });

  it('gives a new fingerprint the next number after the highest known one', () => {
    const known = [
      { number: 2, fingerprint: 'f2' },
      { number: 1, fingerprint: 'f1' },
    ];
    // An unseen fingerprint gets the next number, whatever order the known pairs come in.
    expect(assignDatasetNumber('f3', known)).toEqual({ version: { number: 3, fingerprint: 'f3' }, is_new: true });
  });

  it('gives a returning fingerprint its old number after other versions came between', () => {
    const known = [
      { number: 1, fingerprint: 'f1' },
      { number: 2, fingerprint: 'f2' },
    ];
    // Going back to the first case set reuses v1 instead of taking v3.
    expect(assignDatasetNumber('f1', known)).toEqual({ version: { number: 1, fingerprint: 'f1' }, is_new: false });
  });

  it('compares fingerprints exactly, including letter case', () => {
    // A fingerprint that differs only in case is another dataset.
    expect(assignDatasetNumber('ABC', [{ number: 1, fingerprint: 'abc' }])).toEqual({
      version: { number: 2, fingerprint: 'ABC' },
      is_new: true,
    });
  });
});

describe('datasetLabel: number and first 6 fingerprint characters (AC-45)', () => {
  it.each([
    ['the spec example', { number: 3, fingerprint: '1a2b3c4d5e6f' }, 'v3 · ds-1a2b3c'],
    ['a full sha256 fingerprint', { number: 1, fingerprint: sha256('x') }, `v1 · ds-${sha256('x').slice(0, 6)}`],
    ['a fingerprint of exactly 6 characters', { number: 12, fingerprint: 'abcdef' }, 'v12 · ds-abcdef'],
    ['a fingerprint shorter than 6 characters', { number: 2, fingerprint: 'abc' }, 'v2 · ds-abc'],
  ])('labels %s', (_name, version, expected) => {
    // The label reads "v<number> · ds-<first 6 fingerprint characters>".
    expect(datasetLabel(version)).toBe(expected);
  });
});
