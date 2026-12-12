/**
 * Index rows the onboarding domain reads. Declared here so the domain stays
 * free of the repo-intel facade types, the shared package, and zod; the
 * application layer maps the facade answers into these shapes.
 */

/** One `file_rank` row: an indexed file and its rank. */
export interface RankedFile {
  path: string;
  rank: number;
}

/** One `file_edges` row: `from` imports `to`. */
export interface ImportEdge {
  from: string;
  to: string;
}

/** An indexed file with at least one endpoint fact. */
export interface EndpointFile {
  path: string;
  endpoints: string[];
}
