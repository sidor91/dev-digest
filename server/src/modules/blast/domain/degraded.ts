import type { BlastResult, DegradedReason, IndexState } from '../../repo-intel/types.js';

/** What the blast radius decision reads to tell whether a map is incomplete. */
export interface DegradedInput {
  /** The `REPO_INTEL_ENABLED` setting. */
  repoIntelEnabled: boolean;
  /** The stored index state for the pull's repository. */
  indexState: Pick<IndexState, 'status' | 'reason' | 'degraded' | 'degradedReason'>;
  /** How many changed files were read from the stored diff; 0 when that diff is stale. */
  changedFileCount: number;
  /** The facade's own degraded marker on its blast radius answer. */
  answer: Pick<BlastResult, 'degraded' | 'reason'>;
}

export type DegradedVerdict = { degraded: false } | { degraded: true; reason: DegradedReason };

/**
 * Decides whether a blast radius map is degraded and why, so an incomplete
 * map is never read as "nothing depends on this change". The first match wins:
 * 1. the setting is off → `flag_off`;
 * 2. the index state failed → `index_failed`;
 * 3. the index state carries `repo_too_large` → `repo_too_large`;
 * 4. no index row, or a degraded one → `no_data`;
 * 5. no changed files (a stale stored diff) → `no_data`;
 * 6. a partial index → `index_partial`;
 * 7. the facade answer is degraded → its reason, or `no_data`.
 * Otherwise the map is not degraded.
 */
export function degradedFor(input: DegradedInput): DegradedVerdict {
  const state = input.indexState;
  if (!input.repoIntelEnabled) return { degraded: true, reason: 'flag_off' };
  if (state.status === 'failed') return { degraded: true, reason: 'index_failed' };
  if (state.degradedReason === 'repo_too_large' || state.reason === 'repo_too_large') {
    return { degraded: true, reason: 'repo_too_large' };
  }
  // The facade synthesises a degraded `no_data` state when no index row exists.
  if (state.status === 'degraded' || state.degraded === true) return { degraded: true, reason: 'no_data' };
  if (input.changedFileCount === 0) return { degraded: true, reason: 'no_data' };
  if (state.status === 'partial') return { degraded: true, reason: 'index_partial' };
  if (input.answer.degraded === true) return { degraded: true, reason: input.answer.reason ?? 'no_data' };
  return { degraded: false };
}
