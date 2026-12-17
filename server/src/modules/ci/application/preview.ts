import { CI_CHECK_NAME, RUNNER_DIR, type CiPostAs, type CiTrigger } from '../domain/constants.js';
import type {
  CiAgent,
  CiAgentSource,
  CiFileCodec,
  CiGeneratedFile,
  CiRepo,
  CiSecrets,
  CiSkill,
  CiStore,
  ReplacedInstallation,
  RunnerBundleSource,
} from './ports.js';

export interface CiScope {
  workspaceId: string;
  agentId: string;
}

export interface CiChoices {
  repoId: string;
  triggers: CiTrigger[];
  postAs: CiPostAs;
}

export interface CiPreviewView {
  files: CiGeneratedFile[];
  runner: { path: string; fileCount: number; totalBytes: number; available: boolean };
  checkName: string;
  /** Another agent's installation in the repository that an export would replace (AC-7). */
  replaces: ReplacedInstallation | null;
}

export type CiPreviewResult =
  | { kind: 'not_found'; entity: 'agent' | 'repo' }
  | { kind: 'not_eligible' }
  | { kind: 'generated_secret'; path: string }
  | { kind: 'ok'; preview: CiPreviewView };

export interface CiPreviewDeps {
  source: CiAgentSource;
  store: CiStore;
  codec: CiFileCodec;
  bundle: RunnerBundleSource;
  secrets: CiSecrets;
}

/** The agent, repository and skills of one export, all read inside the workspace. */
export type ExportSubject =
  | { kind: 'not_found'; entity: 'agent' | 'repo' }
  | { kind: 'not_eligible' }
  | { kind: 'found'; agent: CiAgent; repo: CiRepo; skills: CiSkill[] };

/** The runner in CI calls OpenRouter only (spec AC-2). */
const CI_PROVIDER = 'openrouter';

/**
 * Loads the agent, then the repository, both inside the workspace, and refuses
 * an agent the CI runner cannot run (AC-2) before any file is generated.
 */
export async function loadExportSubject(source: CiAgentSource, scope: CiScope, repoId: string): Promise<ExportSubject> {
  const agent = await source.agent(scope.workspaceId, scope.agentId);
  if (!agent) return { kind: 'not_found', entity: 'agent' };
  if (agent.provider !== CI_PROVIDER) return { kind: 'not_eligible' };
  const repo = await source.repo(scope.workspaceId, repoId);
  if (!repo) return { kind: 'not_found', entity: 'repo' };
  const skills = await source.enabledSkills(scope.workspaceId, agent.id);
  return { kind: 'found', agent, repo, skills };
}

/**
 * The installation of a different agent in the repository, or null. The store
 * replaces any installation, even the same agent's, so the agent IDs decide
 * whether this is a replacement the user must confirm (AC-7).
 */
export async function otherAgentInstallation(
  store: CiStore,
  workspaceId: string,
  agentId: string,
  repoId: string,
): Promise<ReplacedInstallation | null> {
  const [current] = await store.listInstallations(workspaceId, { repoId });
  return current && current.agentId !== agentId ? { agentId: current.agentId, agentName: current.agentName } : null;
}

/**
 * The Preview step (AC-8, AC-17, AC-19): the generated files for the current
 * choices and a one-entry summary of the runner bundle, whose contents are
 * never sent.
 */
export async function previewCiExport(deps: CiPreviewDeps, scope: CiScope, choices: CiChoices): Promise<CiPreviewResult> {
  const subject = await loadExportSubject(deps.source, scope, choices.repoId);
  if (subject.kind !== 'found') return subject;
  const generated = deps.codec.generate({
    agent: subject.agent,
    skills: subject.skills,
    triggers: choices.triggers,
    postAs: choices.postAs,
  });
  // The preview sends the generated files, so they must not carry a configured secret either (AC-58).
  const leaking = deps.codec.fileWithKnownSecret(generated.files, await deps.secrets.values());
  if (leaking) return { kind: 'generated_secret', path: leaking };
  const bundle = await deps.bundle.read();
  const replaces = await otherAgentInstallation(deps.store, scope.workspaceId, subject.agent.id, subject.repo.id);
  return {
    kind: 'ok',
    preview: {
      files: generated.files,
      runner: { path: RUNNER_DIR, fileCount: bundle.fileCount, totalBytes: bundle.totalBytes, available: bundle.available },
      checkName: CI_CHECK_NAME,
      replaces,
    },
  };
}
