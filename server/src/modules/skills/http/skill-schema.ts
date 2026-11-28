import { z } from 'zod';
import { SkillType, type Skill } from '@devdigest/shared';
import type { SkillRecord } from '../application/skill-store.js';

export const PostgresText = z.string().refine((value) => !value.includes('\0'), {
  message: 'Text cannot contain a null character',
});

export const SkillFields = z.object({
  name: z.string().trim().min(1).max(200).pipe(PostgresText),
  description: z.string().trim().min(1).max(2_000).pipe(PostgresText),
  type: SkillType,
  body: z.string().max(65_536).refine((body) => body.trim().length > 0, {
    message: 'Markdown body is required',
  }).pipe(PostgresText),
});

export function serializeSkill(skill: SkillRecord): Skill {
  return {
    id: skill.id,
    name: skill.name,
    description: skill.description,
    type: skill.type,
    source: skill.source,
    body: skill.body,
    enabled: skill.enabled,
    version: skill.version,
    evidence_files: skill.evidenceFiles,
  };
}
