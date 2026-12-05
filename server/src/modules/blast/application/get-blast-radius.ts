import { linkShaFor, mapBlastRadius, type BlastMap } from '../domain/blast-map.js';
import type { BlastResult, IndexState, IndexStatus } from '../../repo-intel/types.js';

/** The pull request fields the blast radius needs, read from stored data only. */
export interface BlastPull {
  repoId: string;
  headSha: string;
  /** Stored changed file paths; empty when the stored diff no longer matches the head. */
  changedFiles: string[];
}

export interface BlastPorts {
  /** Workspace-scoped pull lookup; `undefined` for an unknown or foreign pull. */
  loadPull(workspaceId: string, prId: string): Promise<BlastPull | undefined>;
  getIndexState(repoId: string): Promise<IndexState>;
  getBlastRadius(repoId: string, changedFiles: string[]): Promise<BlastResult>;
}

export interface BlastRadiusRead {
  radius: BlastMap & { degraded: boolean; link_sha: string };
  /** What was read, for the request log line. */
  index: { status: IndexStatus; lastIndexedSha: string };
  callers: number;
}

/**
 * Serves a pull request's blast radius from precomputed data only: the
 * stored changed files, the stored index state and the repository index.
 * It never reparses the repository, calls GitHub or calls a model.
 */
export function createGetBlastRadius(ports: BlastPorts) {
  return async (workspaceId: string, prId: string): Promise<BlastRadiusRead | undefined> => {
    const pull = await ports.loadPull(workspaceId, prId);
    if (!pull) return undefined;
    const [state, result] = await Promise.all([
      ports.getIndexState(pull.repoId),
      ports.getBlastRadius(pull.repoId, pull.changedFiles),
    ]);
    const map = mapBlastRadius(result);
    return {
      radius: { ...map, degraded: false, link_sha: linkShaFor(state.lastIndexedSha, pull.headSha) },
      index: { status: state.status, lastIndexedSha: state.lastIndexedSha },
      callers: map.downstream.reduce((n, d) => n + d.callers.length, 0),
    };
  };
}
