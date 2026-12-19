import { AGENTS_DIR, MEMORY_PATH, SKILLS_DIR, WORKFLOW_PATH } from './constants.js';
import { slugify, uniqueSlugs } from './slug.js';

/** Paths of the generated files for one agent (AC-8, plan section 3 "Generated files"). */
export interface CiFileLayout {
  agentSlug: string;
  manifestPath: string;
  /** One entry per enabled skill, in link order. */
  skills: { name: string; slug: string; path: string }[];
  memoryPath: string;
  workflowPath: string;
}

export function manifestPathFor(agentSlug: string): string {
  return `${AGENTS_DIR}${agentSlug}.yaml`;
}

export function skillPathFor(skillSlug: string): string {
  return `${SKILLS_DIR}${skillSlug}.md`;
}

export function ciFileLayout(input: { agentName: string; skillNames: readonly string[] }): CiFileLayout {
  const agentSlug = slugify(input.agentName, 'agent');
  const skillNames = [...input.skillNames];
  const skills = uniqueSlugs(skillNames, 'skill').map((slug, i) => ({
    name: skillNames[i] ?? '',
    slug,
    path: skillPathFor(slug),
  }));
  return {
    agentSlug,
    manifestPath: manifestPathFor(agentSlug),
    skills,
    memoryPath: MEMORY_PATH,
    workflowPath: WORKFLOW_PATH,
  };
}

/**
 * The text the "outdated" digest is computed over (AC-54): the manifest and
 * skill files only, sorted by path in code-unit order, as a JSON list of
 * `[path, contents]` pairs so no path or body can shift a boundary. The hash
 * itself is taken in infrastructure (`node:crypto` is not domain code).
 */
export function outdatedDigestPayload(files: readonly { path: string; contents: string }[]): string {
  const entries = files
    .filter((file) => file.path.startsWith(AGENTS_DIR) || file.path.startsWith(SKILLS_DIR))
    .map((file): [string, string] => [file.path, file.contents])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return JSON.stringify(entries);
}
