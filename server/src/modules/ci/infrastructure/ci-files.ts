import { createHash } from 'node:crypto';
import type { CiFile } from '@devdigest/shared';
import { ciFileLayout, outdatedDigestPayload } from '../domain/files.js';
import { containsKnownSecret } from '../domain/secrets.js';
import { buildWorkflowDocument } from '../domain/workflow.js';
import { buildAgentManifest, renderManifestYaml } from './manifest.js';
import { renderWorkflowYaml } from './yaml-codec.js';

/**
 * The generated files of one export (AC-8): the manifest, one file per enabled
 * skill in link order, the empty memory file and the workflow. The runner
 * bundle is added by the caller (`runner-bundle.ts`). Only the workflow is
 * editable. Deterministic: the same input gives the same bytes and digest
 * (spec Non-functional, Repeatability).
 */
export interface CiFilesInput {
  agent: { name: string; provider: string; model: string; systemPrompt: string; strategy: string; ciFailOn: string };
  /** Enabled skills linked to the agent, in link order. */
  skills: readonly { name: string; body: string }[];
  triggers: readonly string[];
  postAs: string;
  /** Configured secret values (provider keys, GitHub token). Compared only, never logged or returned. */
  secretValues: readonly (string | null | undefined)[];
}

export interface GeneratedCiFiles {
  files: CiFile[];
  manifestPath: string;
  /** sha256 over the manifest and skill files; a change marks an installation outdated (AC-54). */
  digest: string;
}

/** A generated file would carry a configured secret value (AC-58). Names the file, never the value. */
export class GeneratedSecretError extends Error {
  readonly code = 'ci_generated_secret';
  constructor(readonly path: string) {
    super(`The generated file ${path} contains a configured secret value; nothing was exported`);
    this.name = 'GeneratedSecretError';
  }
}

/** Hex sha256 of the outdated-digest payload of the given files (AC-54). */
export function ciFilesDigest(files: readonly { path: string; contents: string }[]): string {
  return createHash('sha256').update(outdatedDigestPayload(files), 'utf8').digest('hex');
}

/** Throws `GeneratedSecretError` for the first file that contains a configured secret value (AC-58). */
export function assertNoKnownSecret(
  files: readonly { path: string; contents: string }[],
  secretValues: readonly (string | null | undefined)[],
): void {
  const leaking = files.find((file) => containsKnownSecret(file.contents, secretValues));
  if (leaking) throw new GeneratedSecretError(leaking.path);
}

export function generateCiFiles(input: CiFilesInput): GeneratedCiFiles {
  const layout = ciFileLayout({ agentName: input.agent.name, skillNames: input.skills.map((skill) => skill.name) });
  const manifest = buildAgentManifest({
    ...input.agent,
    skillSlugs: layout.skills.map((skill) => skill.slug),
  });
  const workflow = buildWorkflowDocument({
    triggers: input.triggers,
    postAs: input.postAs,
    manifestPath: layout.manifestPath,
  });

  const files: CiFile[] = [
    { path: layout.manifestPath, contents: renderManifestYaml(manifest), editable: false },
    ...layout.skills.map((skill, i) => ({ path: skill.path, contents: input.skills[i]?.body ?? '', editable: false })),
    { path: layout.memoryPath, contents: '', editable: false },
    { path: layout.workflowPath, contents: renderWorkflowYaml(workflow), editable: true },
  ];
  assertNoKnownSecret(files, input.secretValues);
  return { files, manifestPath: layout.manifestPath, digest: ciFilesDigest(files) };
}
