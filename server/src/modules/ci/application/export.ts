import { AGENTS_DIR, CI_TRIGGERS, type CiPostAs, type CiTrigger } from '../domain/constants.js';
import type { WorkflowViolation } from '../domain/workflow-rules.js';
import type { CiPreviewDeps, CiScope } from './preview.js';
import { loadExportSubject, otherAgentInstallation } from './preview.js';
import { CiPublishError } from './ports.js';
import type {
  CiGeneratedFile,
  CiProgress,
  CiPullRequestPort,
  CiRepo,
  CiTargetType,
  CiTextFile,
  CiStore,
  InstallationView,
  ReplacedInstallation,
} from './ports.js';

export interface CiExportRequest {
  repoId: string;
  target: CiTargetType;
  action: 'open_pr' | 'files';
  triggers: CiTrigger[];
  postAs: CiPostAs;
  /** The workflow text from the Preview step, possibly edited (AC-10, AC-27). */
  workflow: string;
  confirmReplace: boolean;
}

export type CiExportResult =
  | { kind: 'not_found'; entity: 'agent' | 'repo' }
  | { kind: 'not_eligible' }
  | { kind: 'unsupported_target' }
  | { kind: 'workflow_rules'; violations: WorkflowViolation[] }
  | { kind: 'bundle_unavailable' }
  | { kind: 'replace_not_confirmed'; replaces: ReplacedInstallation }
  | { kind: 'github_token_missing' }
  | { kind: 'generated_secret'; path: string }
  | { kind: 'workflow_scope_required'; githubMessage: string }
  | { kind: 'github_error'; githubMessage: string }
  | { kind: 'zip'; bytes: Uint8Array; installation: InstallationView }
  | { kind: 'pull_request'; installation: InstallationView; files: CiGeneratedFile[]; prUrl: string };

export interface CiExportDeps extends CiPreviewDeps {
  store: CiStore;
  pullRequests: CiPullRequestPort;
}

/** The install branch; never the default branch (AC-28). */
export const INSTALL_BRANCH = 'devdigest/ci';
export const INSTALL_TITLE = 'Add DevDigest CI review';
/** Fixed text: no agent, repository or user text, so nothing in it can mention anyone. */
export const INSTALL_BODY = [
  'This pull request adds the DevDigest CI review: the GitHub Actions workflow',
  '`.github/workflows/devdigest-review.yml`, the agent manifest and skills, and the bundled runner under `.devdigest/`.',
  '',
  'Reviews start after this pull request is merged. Add the `OPENROUTER_API_KEY` secret under',
  'Settings → Secrets and variables → Actions before that. To block merges on findings, require the',
  'check `DevDigest Review` in a ruleset or branch protection.',
].join('\n');

/** `text` with every configured secret value replaced, longest first, so GitHub's message can be shown (AC-58). */
function redactKnownSecrets(text: string, values: readonly string[]): string {
  return [...values]
    .filter((value) => value.trim() !== '')
    .sort((a, b) => b.length - a.length)
    .reduce((redacted, value) => redacted.split(value).join('[redacted]'), text);
}

/** Triggers once each, in the order the workflow lists them (AC-11). */
function canonicalTriggers(triggers: readonly CiTrigger[]): CiTrigger[] {
  return CI_TRIGGERS.filter((trigger) => triggers.includes(trigger));
}

/**
 * Install an agent into a repository as a GitHub Actions review (spec
 * "Install"): by zip (AC-30) or by pull request (AC-28), then record the
 * pending installation (AC-33).
 */
export async function exportCi(
  deps: CiExportDeps,
  scope: CiScope,
  request: CiExportRequest,
  progress: CiProgress = () => undefined,
): Promise<CiExportResult> {
  const subject = await loadExportSubject(deps.source, scope, request.repoId);
  if (subject.kind !== 'found') return subject;
  const { agent, repo, skills } = subject;
  // Only a GitHub Actions workflow is generated (AC-4); another target would be recorded falsely.
  if (request.target !== 'gha') return { kind: 'unsupported_target' };
  const violations = deps.codec.checkWorkflow(request.workflow);
  if (violations.length > 0) return { kind: 'workflow_rules', violations };
  const bundle = await deps.bundle.read();
  if (!bundle.available) return { kind: 'bundle_unavailable' };
  const replaces = await otherAgentInstallation(deps.store, scope.workspaceId, agent.id, repo.id);
  if (replaces && !request.confirmReplace) return { kind: 'replace_not_confirmed', replaces };
  if (request.action === 'open_pr' && !(await deps.secrets.hasGithubToken())) return { kind: 'github_token_missing' };
  const triggers = canonicalTriggers(request.triggers);

  const generated = deps.codec.generate({ agent, skills, triggers, postAs: request.postAs });
  const shown: CiGeneratedFile[] = generated.files.map((file) =>
    file.path === generated.workflowPath ? { ...file, contents: request.workflow } : file,
  );
  const files: CiTextFile[] = [...shown.map(({ path, contents }) => ({ path, contents })), ...bundle.files];
  // The final set, with the submitted workflow and the runner, before it leaves the server (AC-58).
  const secretValues = await deps.secrets.values();
  const leaking = deps.codec.fileWithKnownSecret(files, secretValues);
  if (leaking) return { kind: 'generated_secret', path: leaking };
  const record = (prUrl: string | null) =>
    deps.store.replaceInstallation({
      workspaceId: scope.workspaceId,
      agentId: agent.id,
      repoId: repo.id,
      repoFullName: repo.fullName,
      targetType: request.target,
      configVersion: agent.version,
      ciFailOn: agent.ciFailOn,
      postAs: request.postAs,
      triggers,
      prUrl,
      filesDigest: generated.digest,
    });

  if (request.action === 'files') {
    const bytes = deps.codec.zip(files);
    const { installation } = await record(null);
    return { kind: 'zip', bytes, installation };
  }

  let prUrl: string;
  try {
    prUrl = await publishPullRequest(deps.pullRequests, repo, files, progress);
  } catch (error) {
    // Nothing is recorded when GitHub refuses (AC-31, AC-34).
    if (!(error instanceof CiPublishError)) throw error;
    const kind = error.failure === 'workflow_scope' ? 'workflow_scope_required' : 'github_error';
    return { kind, githubMessage: redactKnownSecrets(error.githubMessage, secretValues) };
  }
  progress('Recording the installation');
  const { installation } = await record(prUrl);
  return { kind: 'pull_request', installation, files: shown, prUrl };
}

/** Commit on `devdigest/ci` from the default branch, then reuse or open its pull request (AC-28, AC-29). */
async function publishPullRequest(
  port: CiPullRequestPort,
  repo: CiRepo,
  files: CiTextFile[],
  progress: CiProgress,
): Promise<string> {
  const ref = { owner: repo.owner, name: repo.name };
  const base = await port.defaultBranch(ref);
  progress(`Committing ${files.length} files to ${INSTALL_BRANCH} from ${base}`);
  // Replacing .devdigest/agents/ deletes another agent's manifest left by an earlier
  // install: the runner needs exactly one manifest there (AC-7 replacement).
  await port.commit(ref, { branch: INSTALL_BRANCH, base, message: INSTALL_TITLE, files, replaceFolders: [AGENTS_DIR] });
  progress(`Looking for an open pull request from ${INSTALL_BRANCH}`);
  const open = await port.findOpenPullRequest(ref, INSTALL_BRANCH);
  if (open) {
    progress('Reusing the open pull request');
    return open;
  }
  progress(`Opening a pull request into ${base}`);
  return port.openPullRequest(ref, { title: INSTALL_TITLE, head: INSTALL_BRANCH, base, body: INSTALL_BODY });
}
