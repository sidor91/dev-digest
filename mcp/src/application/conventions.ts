import type { ConventionDirectory, ConventionRecord, RepositoryDirectory } from './ports.js';
import { resolveRepository } from './resolve.js';

export interface ConventionPorts {
  readonly repositories: RepositoryDirectory;
  readonly conventions: ConventionDirectory;
}

export interface RepositoryConventions {
  /** owner/name as the API spells it. */
  readonly repo: string;
  /** In the order of the API. */
  readonly accepted: readonly ConventionRecord[];
  /** How many still wait for a decision. */
  readonly pending: number;
}

/** Reads what DevDigest already has. It never asks for a scan. */
export async function readConventions(
  ports: ConventionPorts,
  repo: string,
  signal: AbortSignal,
): Promise<RepositoryConventions> {
  const { id, owner, name } = await resolveRepository(ports.repositories, repo, signal);
  const all = await ports.conventions.listConventions(id, signal);
  return {
    repo: `${owner}/${name}`,
    accepted: all.filter((convention) => convention.status === 'accepted'),
    pending: all.filter((convention) => convention.status === 'pending').length,
  };
}
