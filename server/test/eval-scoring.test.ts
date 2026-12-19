import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { datasetFingerprint } from '../src/modules/eval/domain/dataset-version.js';
import {
  SCORING_RULE_VERSION,
  rangesMatch,
  runMetrics,
  scoreCaseTrial,
  type CaseTrialInput,
  type CaseTrialRecord,
  type LineRange,
  type ScoringExpectation,
} from '../src/modules/eval/domain/scoring.js';

function at(file: string, start_line: number, end_line: number): LineRange {
  return { file, start_line, end_line };
}

function mustFind(file: string, start_line: number, end_line: number): ScoringExpectation {
  return { kind: 'must_find', file, start_line, end_line };
}

function mustNotFlag(file: string, start_line: number, end_line: number): ScoringExpectation {
  return { kind: 'must_not_flag', file, start_line, end_line };
}

/** A case-trial with no expectations and no findings; each test sets what it needs. */
function trial(overrides: Partial<CaseTrialInput> = {}): CaseTrialInput {
  return { expectations: [], expect_no_findings: false, kept: [], dropped: [], ...overrides };
}

/** A scored case-trial record, scored by the real rule. */
function scored(overrides: Partial<CaseTrialInput>): CaseTrialRecord {
  return { status: 'scored', score: scoreCaseTrial(trial(overrides)) };
}

const errored: CaseTrialRecord = { status: 'errored' };

describe('rangesMatch: same file and overlapping ranges, both ends inclusive (AC-36, ADR-0001)', () => {
  it.each([
    ['identical ranges', at('a.ts', 10, 12), at('a.ts', 10, 12), true],
    ['ranges that touch at one line (end = start)', at('a.ts', 10, 12), at('a.ts', 12, 15), true],
    ['ranges that touch at one line (start = end)', at('a.ts', 12, 15), at('a.ts', 10, 12), true],
    ['single-line ranges on the same line', at('a.ts', 7, 7), at('a.ts', 7, 7), true],
    ['one range inside the other', at('a.ts', 1, 100), at('a.ts', 40, 41), true],
    ['ranges one line apart (end + 1 = start)', at('a.ts', 10, 12), at('a.ts', 13, 15), false],
    ['ranges one line apart (start - 1 = end)', at('a.ts', 13, 15), at('a.ts', 10, 12), false],
    ['single-line ranges on adjacent lines', at('a.ts', 7, 7), at('a.ts', 8, 8), false],
    ['same lines in a different file', at('a.ts', 10, 12), at('b.ts', 10, 12), false],
    ['paths that differ only in letter case', at('src/A.ts', 1, 5), at('src/a.ts', 1, 5), false],
    ['a path that is a suffix of the other', at('lib/a.ts', 1, 5), at('a.ts', 1, 5), false],
  ])('%s', (_name, a, b, expected) => {
    // A match needs the exact same path and at least one shared line, ends included.
    expect(rangesMatch(a, b)).toBe(expected);
  });
});

describe('scoreCaseTrial: expectation outcomes (AC-36)', () => {
  it('marks a must_find expectation found when a kept finding overlaps it, and missed otherwise', () => {
    const result = scoreCaseTrial(
      trial({
        expectations: [mustFind('a.ts', 10, 12), mustFind('a.ts', 30, 31)],
        kept: [at('a.ts', 12, 14)],
      }),
    );
    // The overlapped must_find is found; the other has no kept finding on it and is missed.
    expect(result.outcomes).toEqual(['found', 'missed']);
  });

  it('marks a must_not_flag expectation hit when a kept finding overlaps it, and not_hit otherwise', () => {
    const result = scoreCaseTrial(
      trial({
        expectations: [mustNotFlag('a.ts', 5, 5), mustNotFlag('b.ts', 5, 5)],
        kept: [at('a.ts', 1, 5)],
      }),
    );
    // A kept finding on a must_not_flag range hits it; one in another file does not.
    expect(result.outcomes).toEqual(['hit', 'not_hit']);
  });

  it('gives every expectation its negative outcome when there are no kept findings', () => {
    const result = scoreCaseTrial(
      trial({ expectations: [mustFind('a.ts', 1, 2), mustNotFlag('a.ts', 9, 9)] }),
    );
    // With nothing kept, a must_find is missed and a must_not_flag is not hit.
    expect(result.outcomes).toEqual(['missed', 'not_hit']);
  });

  it('lets one finding satisfy several overlapping must_find expectations (ADR-0001 known limit)', () => {
    const result = scoreCaseTrial(
      trial({ expectations: [mustFind('a.ts', 1, 5), mustFind('a.ts', 4, 9)], kept: [at('a.ts', 4, 5)] }),
    );
    // A single kept finding on the shared lines finds both expectations.
    expect(result.outcomes).toEqual(['found', 'found']);
  });
});

describe('scoreCaseTrial: kept finding classes (AC-38)', () => {
  it('classifies a kept finding that matches a must_find expectation as a true positive', () => {
    const result = scoreCaseTrial(trial({ expectations: [mustFind('a.ts', 10, 12)], kept: [at('a.ts', 11, 11)] }));
    // A match with at least one must_find makes the finding a true positive.
    expect(result.kept_classes).toEqual(['true_positive']);
  });

  it('classifies a kept finding that matches a must_not_flag expectation as a false positive', () => {
    const result = scoreCaseTrial(trial({ expectations: [mustNotFlag('a.ts', 10, 12)], kept: [at('a.ts', 12, 20)] }));
    // A match with a must_not_flag makes the finding a false positive.
    expect(result.kept_classes).toEqual(['false_positive']);
  });

  it('classifies every kept finding of an "Expect no findings" case as a false positive', () => {
    const result = scoreCaseTrial(trial({ expect_no_findings: true, kept: [at('a.ts', 1, 1), at('b.ts', 50, 60)] }));
    // With "Expect no findings" on, any kept finding is a false positive, wherever it is.
    expect(result.kept_classes).toEqual(['false_positive', 'false_positive']);
  });

  it('classifies a kept finding that matches no expectation as neither', () => {
    const result = scoreCaseTrial(
      trial({
        expectations: [mustFind('a.ts', 10, 12), mustNotFlag('a.ts', 20, 22)],
        kept: [at('a.ts', 13, 19), at('b.ts', 10, 12)],
      }),
    );
    // A finding between the ranges, or in another file, is neither true nor false positive.
    expect(result.kept_classes).toEqual(['neither', 'neither']);
  });

  it('classifies a finding that spans both a must_find and a must_not_flag range as a true positive', () => {
    const result = scoreCaseTrial(
      trial({ expectations: [mustFind('a.ts', 1, 2), mustNotFlag('a.ts', 8, 9)], kept: [at('a.ts', 1, 9)] }),
    );
    // The true-positive rule is listed first in AC-38, so a match with any must_find wins.
    expect(result.kept_classes).toEqual(['true_positive']);
  });
});

describe('scoreCaseTrial: pass rule (AC-41)', () => {
  it.each<[string, Partial<CaseTrialInput>, boolean]>([
    [
      'every must_find found and no must_not_flag hit',
      { expectations: [mustFind('a.ts', 1, 2), mustFind('a.ts', 9, 9), mustNotFlag('a.ts', 20, 20)], kept: [at('a.ts', 2, 2), at('a.ts', 9, 9)] },
      true,
    ],
    [
      'a finding that is neither does not fail the case',
      { expectations: [mustFind('a.ts', 1, 2)], kept: [at('a.ts', 1, 1), at('z.ts', 5, 5)] },
      true,
    ],
    [
      'one must_find missed',
      { expectations: [mustFind('a.ts', 1, 2), mustFind('a.ts', 9, 9)], kept: [at('a.ts', 2, 2)] },
      false,
    ],
    [
      'a must_not_flag hit although every must_find is found',
      { expectations: [mustFind('a.ts', 1, 2), mustNotFlag('a.ts', 20, 20)], kept: [at('a.ts', 1, 1), at('a.ts', 20, 21)] },
      false,
    ],
    ['only must_not_flag expectations and nothing kept', { expectations: [mustNotFlag('a.ts', 5, 5)] }, true],
    ['"Expect no findings" with nothing kept', { expect_no_findings: true }, true],
    ['"Expect no findings" with one kept finding', { expect_no_findings: true, kept: [at('a.ts', 1, 1)] }, false],
  ])('%s', (_name, overrides, expected) => {
    // A case-trial passes only when all must_find are found, no must_not_flag is hit, and an "Expect no findings" case kept nothing.
    expect(scoreCaseTrial(trial(overrides)).pass).toBe(expected);
  });
});

describe('scoreCaseTrial: dropped findings count only as invalid citations (AC-40)', () => {
  it('does not let a dropped finding find a must_find expectation', () => {
    const result = scoreCaseTrial(trial({ expectations: [mustFind('a.ts', 10, 12)], dropped: [at('a.ts', 10, 12)] }));
    // A dropped finding on the expected lines leaves the must_find missed and the case failed.
    expect(result.outcomes).toEqual(['missed']);
    expect(result.pass).toBe(false);
  });

  it('does not let a dropped finding hit a must_not_flag expectation', () => {
    const result = scoreCaseTrial(trial({ expectations: [mustNotFlag('a.ts', 10, 12)], dropped: [at('a.ts', 11, 11)] }));
    // A dropped finding on a must_not_flag range neither hits it nor fails the case.
    expect(result.outcomes).toEqual(['not_hit']);
    expect(result.pass).toBe(true);
  });

  it('does not let a dropped finding fail an "Expect no findings" case', () => {
    const result = scoreCaseTrial(trial({ expect_no_findings: true, dropped: [at('a.ts', 1, 1)] }));
    // Only kept findings count against "Expect no findings"; dropped findings get no class.
    expect(result.pass).toBe(true);
    expect(result.kept_classes).toEqual([]);
  });

  it('reports the number of kept and dropped findings', () => {
    const result = scoreCaseTrial(
      trial({ kept: [at('a.ts', 1, 1)], dropped: [at('a.ts', 900, 901), at('gone.ts', 1, 1)] }),
    );
    // The counts feed the grounding pass rate and the invalid citations of the run.
    expect({ kept: result.kept_count, dropped: result.dropped_count }).toEqual({ kept: 1, dropped: 2 });
  });
});

describe('runMetrics: recall (AC-37)', () => {
  it('divides found must_find expectations by all must_find expectations over scored case-trials', () => {
    const metrics = runMetrics([
      scored({ expectations: [mustFind('a.ts', 1, 1), mustFind('a.ts', 5, 5)], kept: [at('a.ts', 1, 1)] }),
      scored({ expectations: [mustFind('b.ts', 1, 1), mustNotFlag('b.ts', 9, 9)], kept: [at('b.ts', 1, 1)] }),
      scored({ expectations: [mustFind('c.ts', 1, 1)] }),
    ]);
    // 2 of 4 must_find expectations were found; must_not_flag expectations are not counted.
    expect(metrics.recall).toBe(0.5);
  });

  it('is null when the scored case-trials have no must_find expectation', () => {
    const metrics = runMetrics([scored({ expectations: [mustNotFlag('a.ts', 1, 1)] }), scored({ expect_no_findings: true })]);
    // With a zero denominator recall is null (shown as "—").
    expect(metrics.recall).toBeNull();
  });

  it('is null for a run with no case-trials', () => {
    // An empty run has nothing to divide by.
    expect(runMetrics([]).recall).toBeNull();
  });

  it('leaves errored case-trials out of recall (AC-32)', () => {
    const metrics = runMetrics([scored({ expectations: [mustFind('a.ts', 1, 1)], kept: [at('a.ts', 1, 1)] }), errored]);
    // The errored case-trial adds no missed expectation, so recall stays 1.
    expect(metrics.recall).toBe(1);
  });

  it('is null when every case-trial errored', () => {
    // No scored case-trial means no must_find expectation to count.
    expect(runMetrics([errored, errored]).recall).toBeNull();
  });
});

describe('runMetrics: precision (AC-39)', () => {
  it('divides true positives by true and false positives over scored case-trials', () => {
    const metrics = runMetrics([
      // 1 true positive and 1 neither.
      scored({ expectations: [mustFind('a.ts', 1, 1)], kept: [at('a.ts', 1, 1), at('z.ts', 1, 1)] }),
      // 1 false positive on a must_not_flag.
      scored({ expectations: [mustNotFlag('b.ts', 4, 4)], kept: [at('b.ts', 4, 4)] }),
      // 2 false positives in an "Expect no findings" case.
      scored({ expect_no_findings: true, kept: [at('c.ts', 1, 1), at('c.ts', 9, 9)] }),
      // 1 true positive.
      scored({ expectations: [mustFind('d.ts', 3, 3)], kept: [at('d.ts', 2, 3)] }),
    ]);
    // 2 true positives out of 2 + 3 positives; findings that are neither do not count.
    expect(metrics.precision).toBe(0.4);
  });

  it('counts each finding on one must_find as a true positive (ADR-0001 known limit)', () => {
    const metrics = runMetrics([
      scored({ expectations: [mustFind('a.ts', 1, 5), mustNotFlag('a.ts', 9, 9)], kept: [at('a.ts', 1, 1), at('a.ts', 5, 5), at('a.ts', 9, 9)] }),
    ]);
    // Two true positives on the same must_find and one false positive give 2 / 3.
    expect(metrics.precision).toBe(2 / 3);
  });

  it('is null when no kept finding is a true or false positive', () => {
    const metrics = runMetrics([scored({ expectations: [mustFind('a.ts', 1, 1)], kept: [at('z.ts', 1, 1)] })]);
    // Only "neither" findings leave the denominator at zero, so precision is null (shown as "—").
    expect(metrics.precision).toBeNull();
  });

  it('leaves errored case-trials out of precision (AC-32)', () => {
    const metrics = runMetrics([errored, scored({ expectations: [mustFind('a.ts', 1, 1)], kept: [at('a.ts', 1, 1)] })]);
    // The errored case-trial contributes no positives, so precision stays 1.
    expect(metrics.precision).toBe(1);
  });
});

describe('runMetrics: grounding pass rate and invalid citations (AC-40)', () => {
  it('divides kept findings by kept and dropped findings, and counts dropped findings as invalid citations', () => {
    const metrics = runMetrics([
      scored({ kept: [at('a.ts', 1, 1), at('a.ts', 2, 2)], dropped: [at('a.ts', 500, 500)] }),
      scored({ kept: [at('b.ts', 1, 1)], dropped: [] }),
      scored({ kept: [], dropped: [at('c.ts', 7, 7)] }),
    ]);
    // 3 kept out of 5 findings; the 2 dropped findings are the invalid citations.
    expect({ rate: metrics.grounding_pass_rate, invalid: metrics.invalid_citations }).toEqual({ rate: 0.6, invalid: 2 });
  });

  it('is null with no invalid citations when the scored case-trials have no findings at all', () => {
    const metrics = runMetrics([scored({ expect_no_findings: true }), scored({ expectations: [mustFind('a.ts', 1, 1)] })]);
    // No kept or dropped finding leaves the denominator at zero, so the rate is null (shown as "—").
    expect({ rate: metrics.grounding_pass_rate, invalid: metrics.invalid_citations }).toEqual({ rate: null, invalid: 0 });
  });

  it('is 0 when every finding was dropped', () => {
    const metrics = runMetrics([scored({ dropped: [at('a.ts', 1, 1)] })]);
    // A run whose only finding was dropped has a zero rate, not a null one.
    expect({ rate: metrics.grounding_pass_rate, invalid: metrics.invalid_citations }).toEqual({ rate: 0, invalid: 1 });
  });

  it('leaves errored case-trials out of the grounding pass rate (AC-32)', () => {
    const metrics = runMetrics([errored, scored({ kept: [at('a.ts', 1, 1)] })]);
    // The errored case-trial adds no dropped finding.
    expect({ rate: metrics.grounding_pass_rate, invalid: metrics.invalid_citations }).toEqual({ rate: 1, invalid: 0 });
  });
});

describe('runMetrics: passed, scored and errored case-trials (AC-41, AC-32)', () => {
  it('counts passed case-trials out of scored ones, and errored ones separately', () => {
    const metrics = runMetrics([
      scored({ expectations: [mustFind('a.ts', 1, 1)], kept: [at('a.ts', 1, 1)] }),
      scored({ expectations: [mustFind('a.ts', 1, 1)] }),
      scored({ expect_no_findings: true }),
      errored,
      errored,
    ]);
    // 2 of 3 scored case-trials passed; the 2 errored ones are neither passed nor scored.
    expect({
      passed: metrics.case_trials_passed,
      scored: metrics.case_trials_scored,
      errored: metrics.case_trials_errored,
    }).toEqual({ passed: 2, scored: 3, errored: 2 });
  });

  it('reports zero scored case-trials and null rates when every case-trial errored', () => {
    // A run of only errored case-trials has no scored case-trial and no metric value.
    expect(runMetrics([errored, errored, errored])).toEqual({
      recall: null,
      precision: null,
      grounding_pass_rate: null,
      invalid_citations: 0,
      case_trials_passed: 0,
      case_trials_scored: 0,
      case_trials_errored: 3,
    });
  });
});

describe('SCORING_RULE_VERSION (ADR-0001, AC-44)', () => {
  it('names the file-line-overlap rule, version 1', () => {
    // Every run stores this version so runs scored by a different rule are not compared silently.
    expect(SCORING_RULE_VERSION).toBe('file-line-overlap/1');
  });
});

const evalDomainDir = path.resolve(import.meta.dirname, '../src/modules/eval/domain');

/** Every module specifier a source file imports or re-exports, static or dynamic. */
function importSpecifiers(source: string): string[] {
  const patterns = [/\bfrom\s+['"]([^'"]+)['"]/g, /\bimport\s+['"]([^'"]+)['"]/g, /\b(?:import|require)\s*\(\s*['"]([^'"]+)['"]/g];
  return patterns.flatMap((pattern) => [...source.matchAll(pattern)].map((match) => match[1]!));
}

describe('scoring makes no model call (AC-42)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(['scoring.ts', 'dataset-version.ts'])('%s imports nothing outside modules/eval/domain/', (file) => {
    const source = readFileSync(path.join(evalDomainDir, file), 'utf8');
    const outside = importSpecifiers(source).filter(
      (specifier) => !specifier.startsWith('.') || !path.resolve(evalDomainDir, specifier).startsWith(evalDomainDir + path.sep),
    );
    // Scoring code reaches no provider, SDK, network or Node builtin: only sibling domain files.
    expect(outside).toEqual([]);
  });

  it('scores a run and fingerprints its cases with every network call failing', () => {
    const fetchMock = vi.fn(() => {
      throw new Error('network is not allowed in scoring');
    });
    vi.stubGlobal('fetch', fetchMock);
    const metrics = runMetrics([
      scored({ expectations: [mustFind('a.ts', 1, 1), mustNotFlag('a.ts', 9, 9)], kept: [at('a.ts', 1, 1)], dropped: [at('a.ts', 99, 99)] }),
      errored,
    ]);
    const fingerprint = datasetFingerprint(
      [{ input_diff: 'd', pr_title: 't', pr_description: '', expectations: [mustFind('a.ts', 1, 1)], expect_no_findings: false }],
      (text) => `len:${text.length}`,
    );
    // The scores come out without any fetch call.
    expect(metrics).toEqual({
      recall: 1,
      precision: 1,
      grounding_pass_rate: 0.5,
      invalid_citations: 1,
      case_trials_passed: 1,
      case_trials_scored: 1,
      case_trials_errored: 1,
    });
    expect(fingerprint).toMatch(/^len:\d+$/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
