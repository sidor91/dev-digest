export interface RunSkill {
  id: string;
  name: string;
  version: number;
}

/** Skill metadata and Markdown captured before background preparation. */
export interface RunSkillSnapshot extends RunSkill {
  body: string;
}
