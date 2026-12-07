import { describe, it, expect } from 'vitest';
import { degradedFor, type DegradedInput } from '../src/modules/blast/domain/degraded.js';

/** A healthy baseline; each case overrides the two conditions it pits against each other. */
function input(overrides: Partial<DegradedInput> = {}): DegradedInput {
  return {
    repoIntelEnabled: true,
    indexState: { status: 'full' },
    changedFileCount: 3,
    answer: { degraded: false },
    ...overrides,
  };
}

const flagOff = { repoIntelEnabled: false };
const failed = { indexState: { status: 'failed' as const } };
const tooLarge = { indexState: { status: 'full' as const, degradedReason: 'repo_too_large' as const } };
const degradedState = { indexState: { status: 'degraded' as const } };
const staleDiff = { changedFileCount: 0 };
const partial = { indexState: { status: 'partial' as const } };
const facadeDegraded = { answer: { degraded: true, reason: 'repo_too_large' as const } };

describe('degradedFor: the first matching rule wins', () => {
  it('reports a healthy map as not degraded', () => {
    expect(degradedFor(input())).toEqual({ degraded: false });
  });

  it.each([
    ['flag off over a failed index', { ...flagOff, ...failed }, 'flag_off'],
    ['flag off over a too-large repo', { ...flagOff, ...tooLarge }, 'flag_off'],
    ['flag off over a degraded index state', { ...flagOff, ...degradedState }, 'flag_off'],
    ['flag off over a stale diff', { ...flagOff, ...staleDiff }, 'flag_off'],
    ['flag off over a partial index', { ...flagOff, ...partial }, 'flag_off'],
    ['flag off over a degraded facade answer', { ...flagOff, ...facadeDegraded }, 'flag_off'],
    ['failed index over a too-large repo', { indexState: { status: 'failed', degradedReason: 'repo_too_large' } }, 'index_failed'],
    ['failed index over a stale diff', { ...failed, ...staleDiff }, 'index_failed'],
    ['too-large repo over a degraded index state', { indexState: { status: 'degraded', degradedReason: 'repo_too_large' } }, 'repo_too_large'],
    ['too-large reason string over a degraded index state', { indexState: { status: 'degraded', reason: 'repo_too_large' } }, 'repo_too_large'],
    ['degraded flag over a partial index', { indexState: { status: 'partial', degraded: true } }, 'no_data'],
    ['stale diff over a partial index', { ...staleDiff, ...partial }, 'no_data'],
    ['stale diff over a degraded facade answer', { ...staleDiff, ...facadeDegraded }, 'no_data'],
    ['partial index over a degraded facade answer', { ...partial, ...facadeDegraded }, 'index_partial'],
  ] satisfies Array<[string, Partial<DegradedInput>, string]>)('%s', (_name, overrides, reason) => {
    expect(degradedFor(input(overrides))).toEqual({ degraded: true, reason });
  });

  it('passes on the facade reason when only the facade answer is degraded', () => {
    expect(degradedFor(input(facadeDegraded))).toEqual({ degraded: true, reason: 'repo_too_large' });
  });

  it('falls back to no_data when the degraded facade answer has no reason', () => {
    expect(degradedFor(input({ answer: { degraded: true } }))).toEqual({ degraded: true, reason: 'no_data' });
  });
});
