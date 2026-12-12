/** Why a tour cannot be generated for a repository. */
export type AvailabilityReason =
  | 'not_cloned'
  | 'repo_intel_off'
  | 'not_indexed'
  | 'index_failed'
  | 'index_incomplete';

export type Availability =
  | { canGenerate: true; reason: null }
  | { canGenerate: false; reason: AvailabilityReason };

/** The parts of the repository index state the availability rule reads. */
export interface AvailabilityIndexState {
  status: 'full' | 'partial' | 'degraded' | 'failed';
  lastIndexedSha: string;
  updatedAt: Date;
}

export interface AvailabilityInput {
  cloned: boolean;
  repoIntelEnabled: boolean;
  indexState: AvailabilityIndexState;
}

/**
 * Whether a tour can be generated now, and why not. The first match wins, in
 * the order the user chose (plan decision 5, Q4 (b)):
 * 1. no local copy → `not_cloned`;
 * 2. repository indexing off → `repo_intel_off`;
 * 3. no index row → `not_indexed`;
 * 4. the last indexing failed → `index_failed`;
 * 5. a partial or degraded index → `index_incomplete`.
 */
export function availabilityFor(input: AvailabilityInput): Availability {
  const reason = unavailableReason(input);
  return reason === null ? { canGenerate: true, reason: null } : { canGenerate: false, reason };
}

function unavailableReason({ cloned, repoIntelEnabled, indexState }: AvailabilityInput): AvailabilityReason | null {
  if (!cloned) return 'not_cloned';
  if (!repoIntelEnabled) return 'repo_intel_off';
  if (!hasIndexRow(indexState)) return 'not_indexed';
  if (indexState.status === 'failed') return 'index_failed';
  if (indexState.status === 'partial' || indexState.status === 'degraded') return 'index_incomplete';
  return null;
}

/**
 * The repo-intel facade never throws for a missing index: it synthesises a
 * state with an empty indexed sha and an update time at the epoch. A stored
 * row always carries its real update time, so a failed first index (empty
 * sha, real time) still counts as a row and reports `index_failed`.
 */
function hasIndexRow(state: AvailabilityIndexState): boolean {
  return !(state.lastIndexedSha === '' && state.updatedAt.getTime() === 0);
}

/**
 * A stored tour is out of date when the index has a commit and it differs
 * from the commit stored with the tour (AC-19). No tour, or no indexed commit,
 * is never out of date.
 */
export function isOutOfDate(indexedSha: string, tourSha: string | null): boolean {
  if (tourSha === null) return false;
  const indexed = indexedSha.trim();
  return indexed !== '' && indexed !== tourSha;
}
