import { describe, it, expect } from 'vitest';
import { FAIL_ON_MIN_RANK } from '@devdigest/reviewer-core/output/to-review.js';
import { CiFailOn } from '@devdigest/shared';
import { CI_FAIL_ON } from '../src/modules/ci/domain/constants.js';
import { CI_FAIL_ON_MIN_RANK, ciVerdict } from '../src/modules/ci/domain/verdict.js';

// AC-41: blocked if the counts trip "Fail CI on"; passed if not and GitHub
// reports success; error otherwise.

describe('CI gate rank table', () => {
  it('equals the reviewer-core gate used by the runner', () => {
    expect(CI_FAIL_ON_MIN_RANK).toEqual(FAIL_ON_MIN_RANK);
  });

  it('covers exactly the contract levels', () => {
    expect([...CI_FAIL_ON]).toEqual(CiFailOn.options);
  });
});

type Counts = { critical: number; warning: number; suggestion: number };
const none: Counts = { critical: 0, warning: 0, suggestion: 0 };
const onlyCritical: Counts = { ...none, critical: 1 };
const onlyWarning: Counts = { ...none, warning: 2 };
const onlySuggestion: Counts = { ...none, suggestion: 3 };

// Which counts trip each level (derived from the rank table: never trips
// nothing; critical trips CRITICAL; warning trips WARNING and up; any trips all).
const cases: { failOn: CiFailOn; counts: Counts; tripped: boolean }[] = [
  { failOn: 'never', counts: onlyCritical, tripped: false },
  { failOn: 'never', counts: none, tripped: false },
  { failOn: 'critical', counts: onlyCritical, tripped: true },
  { failOn: 'critical', counts: onlyWarning, tripped: false },
  { failOn: 'critical', counts: onlySuggestion, tripped: false },
  { failOn: 'warning', counts: onlyCritical, tripped: true },
  { failOn: 'warning', counts: onlyWarning, tripped: true },
  { failOn: 'warning', counts: onlySuggestion, tripped: false },
  { failOn: 'any', counts: onlySuggestion, tripped: true },
  { failOn: 'any', counts: onlyWarning, tripped: true },
  { failOn: 'any', counts: none, tripped: false },
];

describe('ciVerdict', () => {
  it.each(cases)('$failOn with $counts and success → tripped $tripped', ({ failOn, counts, tripped }) => {
    expect(ciVerdict({ counts, failOn, conclusion: 'success' })).toBe(tripped ? 'blocked' : 'passed');
  });

  it.each(cases)('$failOn with $counts and failure → tripped $tripped', ({ failOn, counts, tripped }) => {
    // The runner exits non-zero when the gate trips, so the run fails: still blocked.
    expect(ciVerdict({ counts, failOn, conclusion: 'failure' })).toBe(tripped ? 'blocked' : 'error');
  });

  it.each(['cancelled', 'timed_out', null])('is error for an untripped run with conclusion %s', (conclusion) => {
    expect(ciVerdict({ counts: none, failOn: 'critical', conclusion })).toBe('error');
  });

  it('treats missing severity counts as zero', () => {
    expect(ciVerdict({ counts: { critical: null }, failOn: 'any', conclusion: 'success' })).toBe('passed');
    expect(ciVerdict({ counts: { warning: 1 }, failOn: 'warning', conclusion: 'success' })).toBe('blocked');
  });
});
