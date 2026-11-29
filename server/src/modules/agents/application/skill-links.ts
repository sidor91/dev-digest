export const MAX_SKILL_ORDER = 2_147_483_647;

export interface SkillLink {
  agentId: string;
  skillId: string;
  order: number;
  enabled: boolean;
}

export type SkillLinkChange =
  | { kind: 'replace'; skills: { skillId: string; enabled?: boolean }[] }
  | { kind: 'link'; skillId: string; order?: number; enabled?: boolean };

export type SkillLinkResult =
  | { kind: 'ok'; links: SkillLink[] }
  | { kind: 'agent-not-found' }
  | { kind: 'unknown-skill' };

export interface AgentSkillStore {
  list(workspaceId: string, agentId: string): Promise<SkillLinkResult>;
  update(workspaceId: string, agentId: string, change: SkillLinkChange): Promise<SkillLinkResult>;
}
