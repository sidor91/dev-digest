/** Persist imported metadata and attach patches only to their captured revision. */
export interface PullImport {
  begin(): Promise<bigint>;
  metadata(workspaceId: string, repoId: string, pull: ImportedPull, order: bigint): Promise<void>;
  /** True when the fetched metadata can be returned as the current detail. */
  detail(workspaceId: string, prId: string, pull: ImportedPullDetail, order: bigint): Promise<boolean>;
  readLocalDetail(workspaceId: string, prId: string): Promise<Omit<ImportedPullDetail, 'linked_issue'> | undefined>;
}

interface ImportedPull {
  number: number;
  title: string;
  author: string;
  branch: string;
  base: string;
  head_sha: string;
  base_sha?: string | null;
  body?: string | null;
  additions: number;
  deletions: number;
  files_count: number;
  status: string;
  opened_at?: string | null;
  updated_at?: string | null;
}

interface ImportedPullDetail extends ImportedPull {
  files: { path: string; additions: number; deletions: number; patch?: string | null }[];
  commits: { sha: string; message: string; author: string; committed_at?: string | null }[];
  linked_issue?: { number: number } | null;
}
