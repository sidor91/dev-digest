const SECTION_SOURCES = {
  system: 'agent_configuration',
  task: 'review_task',
  'pr-identity': 'pull_request',
  'pr-intent': 'saved_intent',
  'pr-description': 'pull_request',
  skills: 'agent_skills',
  memory: 'review_memory',
  'repo-map': 'repository_index',
  specs: 'project_specification',
  callers: 'repository_index',
  diff: 'git_diff',
  'intent-system': 'classifier_template',
  'pull-request': 'pull_request',
  'candidate-references': 'intent_references',
  'indirect-evidence': 'git_metadata',
  'source-excerpt': 'document_excerpt',
} as const;

export type PromptSectionName = keyof typeof SECTION_SOURCES;

export interface PromptSection {
  name: PromptSectionName;
  source: (typeof SECTION_SOURCES)[PromptSectionName];
  characters: number;
  status: 'included' | 'omitted' | 'truncated';
}

/** Describe a rendered block without returning any of its text. */
export function describePromptSection(name: PromptSectionName, text: string | undefined, truncated = false): PromptSection {
  let characters = 0;
  // A string iterator counts Unicode code points, including surrogate pairs, without copying the diff.
  if (text !== undefined) for (const _ of text) characters++;
  return {
    name,
    source: SECTION_SOURCES[name],
    characters,
    status: text === undefined ? 'omitted' : truncated ? 'truncated' : 'included',
  };
}
