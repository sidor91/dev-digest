import { describe, expect, it } from 'vitest';
import { EvalCaseInput } from '@devdigest/shared';
import { parseUnifiedDiff } from '../src/adapters/git/diff-parser.js';
import { SECURITY_EVAL_CASES, type SeedEvalCase } from '../src/db/seed-evals.js';
import { checkCase } from '../src/modules/eval/domain/case-rules.js';

/**
 * T8 (SPEC-2026-12-13-eval-pipeline AC-68, supports AC-70): the content of the
 * seeded Security Reviewer case set, checked without a database.
 */

const byName = SECURITY_EVAL_CASES.map((seeded) => [seeded.name, seeded] as const);

const hasKind = (seeded: SeedEvalCase, kind: 'must_find' | 'must_not_flag') =>
  seeded.expectations.some((expectation) => expectation.kind === kind);

/** New-side line numbers of the `+` lines of each file, read straight from the diff text. */
function addedLines(rawDiff: string): Map<string, Set<number>> {
  const added = new Map<string, Set<number>>();
  let lines: Set<number> | undefined;
  let next = 0;
  for (const line of rawDiff.split('\n')) {
    const file = /^\+\+\+ b\/(.+)$/.exec(line);
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (file) {
      lines = new Set();
      added.set(file[1]!, lines);
    } else if (hunk) {
      next = Number(hunk[1]);
    } else if (line.startsWith('+') && lines) {
      lines.add(next++);
    } else if (line.startsWith(' ')) {
      next++;
    }
  }
  return added;
}

/** Key formats that real providers issue; a seeded diff must not contain one (spec, Untrusted inputs). */
const REAL_KEY_FORMATS = [
  /sk_(?:live|test)_[0-9a-zA-Z]{24,}/, // Stripe
  /AKIA[0-9A-Z]{16}/, // AWS access key ID
  /gh[pousr]_[0-9A-Za-z]{36}/, // GitHub token
  /xox[abprs]-[0-9A-Za-z-]{10,}/, // Slack token
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/, // PEM private key
  /sk-[A-Za-z0-9]{32,}/, // OpenAI-style key
];

describe('seeded Security Reviewer eval cases', () => {
  it('has at least 8 cases (AC-68)', () => {
    // The default seed creates at least 8 eval cases for the Security Reviewer.
    expect(SECURITY_EVAL_CASES.length).toBeGreaterThanOrEqual(8);
  });

  it('includes a must_find case, a must_not_flag case and an "Expect no findings" case (AC-68)', () => {
    // Each of the three kinds of case the spec names is seeded at least once.
    expect({
      mustFind: SECURITY_EVAL_CASES.some((seeded) => hasKind(seeded, 'must_find')),
      mustNotFlag: SECURITY_EVAL_CASES.some((seeded) => hasKind(seeded, 'must_not_flag')),
      expectNoFindings: SECURITY_EVAL_CASES.some((seeded) => seeded.expect_no_findings),
    }).toEqual({ mustFind: true, mustNotFlag: true, expectNoFindings: true });
  });

  it('mixes cases that measure recall with cases that measure precision (supports AC-70)', () => {
    const recallCases = SECURITY_EVAL_CASES.filter((seeded) => hasKind(seeded, 'must_find'));
    const precisionCases = SECURITY_EVAL_CASES.filter(
      (seeded) => hasKind(seeded, 'must_not_flag') || seeded.expect_no_findings,
    );
    // A prompt that misses issues lowers recall over several cases, and one that over-reports lowers precision.
    expect(recallCases.length).toBeGreaterThanOrEqual(3);
    expect(precisionCases.length).toBeGreaterThanOrEqual(3);
  });

  it('gives every case its own name, ignoring letter case, and its own seed key (AC-15, AC-69)', () => {
    const names = SECURITY_EVAL_CASES.map((seeded) => seeded.name.toLowerCase());
    const keys = SECURITY_EVAL_CASES.map((seeded) => seeded.seed_key);
    // No two seeded cases share a name or a seed key.
    expect(new Set(names).size).toBe(names.length);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it.each(byName)('"%s" is a valid case body for the case routes', (_name, seeded) => {
    const { seed_key: _key, ...body } = seeded;
    // The seeded content parses with the shared case contract, as a saved case must.
    expect(EvalCaseInput.safeParse(body).success).toBe(true);
  });

  it.each(byName)('"%s" passes the case rules, so every expectation touches a hunk (AC-68, AC-11..AC-14)', (_name, seeded) => {
    // The diff parses into a file with a hunk, and every expectation lies on lines a hunk covers.
    expect(checkCase(seeded, parseUnifiedDiff(seeded.input_diff))).toEqual([]);
  });

  it.each(byName)('"%s" points each expectation at a line the diff adds', (_name, seeded) => {
    const added = addedLines(seeded.input_diff);
    const pointsAtAddedLine = seeded.expectations.map((expectation) => {
      const lines = added.get(expectation.file) ?? new Set<number>();
      return [...lines].some((line) => line >= expectation.start_line && line <= expectation.end_line);
    });
    // An expectation is about the change, so its range includes an added line of its file.
    expect(pointsAtAddedLine).toEqual(seeded.expectations.map(() => true));
  });

  it.each(byName)('"%s" holds no key in a real provider format (spec, Untrusted inputs)', (_name, seeded) => {
    const text = [seeded.input_diff, seeded.pr_title, seeded.pr_description, seeded.notes ?? ''].join('\n');
    // Seeded case diffs use fake keys only.
    expect(REAL_KEY_FORMATS.filter((format) => format.test(text))).toEqual([]);
  });
});
