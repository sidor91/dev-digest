export type SkillType = 'rubric' | 'convention' | 'security' | 'custom';

interface SkillContent {
  name: string;
  description: string;
  type: SkillType;
  body: string;
}

export interface NewSkill extends SkillContent {
  source: 'manual' | 'imported_file';
}

export interface SkillRecord extends SkillContent {
  id: string;
  source: NewSkill['source'] | 'imported_url' | 'extracted' | 'community';
  enabled: boolean;
  version: number;
  evidenceFiles: string[] | null;
}

export type SkillPatch = Partial<SkillContent & { enabled: boolean }>;

export interface SkillSnapshot {
  version: number;
  body: string;
  createdAt: Date;
}

interface SkillMetrics {
  used_by: number;
  runs_30d: number;
  workspace_runs_30d: number;
  findings_30d: number;
  accepted_30d: number;
  decided_30d: number;
}

export interface SkillSummary extends SkillMetrics {
  id: string;
}

export interface SkillStats extends SkillMetrics {
  agents: { id: string; name: string; enabled: boolean }[];
  categories: { category: string; count: number }[];
}

export interface SkillStore {
  list(workspaceId: string): Promise<SkillRecord[]>;
  get(workspaceId: string, skillId: string): Promise<SkillRecord | undefined>;
  create(workspaceId: string, input: NewSkill): Promise<SkillRecord>;
  update(workspaceId: string, skillId: string, patch: SkillPatch): Promise<SkillRecord | undefined>;
  delete(workspaceId: string, skillId: string): Promise<boolean>;
  versions(workspaceId: string, skillId: string): Promise<SkillSnapshot[] | undefined>;
  restore(workspaceId: string, skillId: string, version: number): Promise<SkillRecord | undefined>;
  summaries(workspaceId: string): Promise<SkillSummary[]>;
  stats(workspaceId: string, skillId: string): Promise<SkillStats | undefined>;
}
