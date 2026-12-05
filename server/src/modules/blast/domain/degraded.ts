import type { DegradedReason, IndexStatus } from '../../repo-intel/types.js';

/** What the blast radius decision reads to tell whether a map is incomplete. */
export interface DegradedInput {
  /** The `REPO_INTEL_ENABLED` setting. */
  repoIntelEnabled: boolean;
  /** The stored index state's status for the pull's repository. */
  indexStatus: IndexStatus;
}

export type DegradedVerdict = { degraded: false } | { degraded: true; reason: DegradedReason };

/**
 * Decides whether a blast radius map is degraded and why, so an incomplete
 * map is never read as "nothing depends on this change". Rules are checked
 * in order and the first match wins.
 */
export function degradedFor(input: DegradedInput): DegradedVerdict {
  if (!input.repoIntelEnabled) return { degraded: true, reason: 'flag_off' };
  if (input.indexStatus === 'failed') return { degraded: true, reason: 'index_failed' };
  return { degraded: false };
}
