import type { DegradedReason } from '../../repo-intel/types.js';

/** What the blast radius decision reads to tell whether a map is incomplete. */
export interface DegradedInput {
  /** The `REPO_INTEL_ENABLED` setting. */
  repoIntelEnabled: boolean;
}

export type DegradedVerdict = { degraded: false } | { degraded: true; reason: DegradedReason };

/**
 * Decides whether a blast radius map is degraded and why, so an incomplete
 * map is never read as "nothing depends on this change". Rules are checked
 * in order and the first match wins.
 */
export function degradedFor(input: DegradedInput): DegradedVerdict {
  if (!input.repoIntelEnabled) return { degraded: true, reason: 'flag_off' };
  return { degraded: false };
}
