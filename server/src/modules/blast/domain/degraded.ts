import type { DegradedReason, IndexState } from '../../repo-intel/types.js';

/** What the blast radius decision reads to tell whether a map is incomplete. */
export interface DegradedInput {
  /** The `REPO_INTEL_ENABLED` setting. */
  repoIntelEnabled: boolean;
  /** The stored index state for the pull's repository. */
  indexState: Pick<IndexState, 'status' | 'reason' | 'degraded' | 'degradedReason'>;
  /** How many changed files were read from the stored diff; 0 when that diff is stale. */
  changedFileCount: number;
}

export type DegradedVerdict = { degraded: false } | { degraded: true; reason: DegradedReason };

/**
 * Decides whether a blast radius map is degraded and why, so an incomplete
 * map is never read as "nothing depends on this change". Rules are checked
 * in order and the first match wins.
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
  // A stale stored diff reads back no changed files, so there is nothing to look up.
  if (input.changedFileCount === 0) return { degraded: true, reason: 'no_data' };
  if (state.status === 'partial') return { degraded: true, reason: 'index_partial' };
  return { degraded: false };
}
