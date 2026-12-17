import { stringify } from 'yaml';
import { AgentManifest } from '@devdigest/shared';

/**
 * The agent manifest `.devdigest/agents/<agent-slug>.yaml` (AC-9). Validated
 * against the same `AgentManifest` contract the runner reads, so a manifest
 * the runner would reject is never generated. Lifted from
 * `origin/full-functionality:server/src/modules/ci/manifest.ts`.
 */
export interface ManifestSource {
  name: string;
  provider: string;
  model: string;
  systemPrompt: string;
  strategy: string;
  ciFailOn: string;
  /** Skill slugs in link order. */
  skillSlugs: readonly string[];
}

export function buildAgentManifest(source: ManifestSource): AgentManifest {
  const result = AgentManifest.safeParse({
    name: source.name,
    provider: source.provider,
    model: source.model,
    system_prompt: source.systemPrompt,
    skills: [...source.skillSlugs],
    strategy: source.strategy,
    ci_fail_on: source.ciFailOn,
  });
  if (!result.success) {
    const fields = [...new Set(result.error.issues.map((issue) => issue.path.join('.')))].join(', ');
    throw new Error(`The generated agent manifest is not valid (fields: ${fields})`);
  }
  return result.data;
}

/**
 * YAML text of the manifest. Keys follow the contract's order; the serializer
 * quotes every value, and `lineWidth: 0` keeps long prompts unfolded, so the
 * same manifest always gives the same bytes.
 */
export function renderManifestYaml(manifest: AgentManifest): string {
  return stringify(manifest, { lineWidth: 0 });
}
