import {
  AGENT_NOT_ON_BASE_NOTICE,
  AGENTS_DIR,
  CI_CHECK_NAME,
  CI_POST_AS,
  CI_TRIGGERS,
  DEVDIGEST_DIR,
  JOB_TIMEOUT_MINUTES,
  MANIFEST_ENV_VAR,
  MISSING_KEY_MESSAGE,
  NODE_VERSION,
  NOT_INSTALLED_NOTICE,
  OPENROUTER_SECRET_NAME,
  PINNED_ACTIONS,
  RESULT_ARTIFACT_NAME,
  RESULT_FILE_NAME,
  RUN_META_FILE_NAME,
  RUNNER_ENTRY,
  type CiPostAs,
  type CiTrigger,
} from './constants.js';

/**
 * The generated GitHub Actions workflow as a plain object (plan section 3,
 * "Workflow shape"); infrastructure renders it as YAML. Pure and
 * deterministic: the same input gives the same object with the same key order.
 *
 * Safety (AC-11 to AC-18, AC-63 to AC-66): `pull_request` only; workflow-level
 * permissions `contents: read` and `pull-requests: write`; actions pinned to
 * commit SHAs; every GitHub expression sits in `env` or the concurrency group,
 * never in a `run` script, and the scripts are fixed text. The only caller
 * inputs are re-checked against closed sets here.
 */

export interface WorkflowStep {
  name: string;
  id?: string;
  if?: string;
  uses?: string;
  with?: Record<string, string>;
  env?: Record<string, string>;
  run?: string;
}

export interface WorkflowDocument {
  name: string;
  on: { pull_request: { types: CiTrigger[] } };
  permissions: { contents: 'read'; 'pull-requests': 'write' };
  concurrency: { group: string; 'cancel-in-progress': true };
  jobs: {
    review: { name: string; 'runs-on': string; 'timeout-minutes': number; steps: WorkflowStep[] };
  };
}

export interface BuildWorkflowInput {
  /** Pull-request event types from Configure (AC-21). */
  triggers: readonly string[];
  /** "Post results as" choice (AC-22). */
  postAs: string;
  /** Path of the agent manifest, `.devdigest/agents/<agent-slug>.yaml`. */
  manifestPath: string;
}

const BASE_CONFIG_STEP_ID = 'base-config';
const INSTALLED = `steps.${BASE_CONFIG_STEP_ID}.outputs.installed == 'true'`;
const MANIFEST_PATH = new RegExp(`^${AGENTS_DIR.replace(/[.]/g, '\\.')}[a-z0-9-]+\\.yaml$`);

/** Text for a single-quoted shell string; the fixed messages never contain a quote. */
function singleQuoted(text: string): string {
  if (text.includes("'")) throw new Error('A workflow message must not contain a single quote');
  return `'${text}'`;
}

/**
 * AC-63, AC-66: review with the `.devdigest/` of the base commit, or stop with a
 * notice. The base must hold this agent's manifest and the runner: a pull
 * request that replaces or renames the agent finds `.devdigest/` on the base
 * without them, and the runner would fail with no result.
 *
 * Checkout keeps no credentials in the Git config, so this fetch carries the
 * token itself, as the same header checkout would have stored: through
 * `GIT_CONFIG_*` for this one command, never on a command line or on disk.
 */
const BASE_CONFIG_SCRIPT = [
  'set -euo pipefail',
  `auth="AUTHORIZATION: basic $(printf 'x-access-token:%s' "$GITHUB_TOKEN" | base64 | tr -d '\\n')"`,
  'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0="http.${GITHUB_SERVER_URL:-https://github.com}/.extraheader" GIT_CONFIG_VALUE_0="$auth" \\',
  '  git fetch --no-tags --depth=1 origin "$BASE_SHA"',
  'unset auth',
  `if git cat-file -e "$BASE_SHA:$${MANIFEST_ENV_VAR}" 2>/dev/null && git cat-file -e "$BASE_SHA:${RUNNER_ENTRY}" 2>/dev/null; then`,
  `  rm -rf ${DEVDIGEST_DIR}`,
  `  git checkout "$BASE_SHA" -- ${DEVDIGEST_DIR}`,
  '  echo "installed=true" >> "$GITHUB_OUTPUT"',
  `elif git cat-file -e "$BASE_SHA:${DEVDIGEST_DIR}" 2>/dev/null; then`,
  `  echo ${singleQuoted(`::notice::${AGENT_NOT_ON_BASE_NOTICE}`)}`,
  '  echo "installed=false" >> "$GITHUB_OUTPUT"',
  'else',
  `  echo ${singleQuoted(`::notice::${NOT_INSTALLED_NOTICE}`)}`,
  '  echo "installed=false" >> "$GITHUB_OUTPUT"',
  'fi',
  '',
].join('\n');

/** AC-18: a fork pull request (head repository differs or is gone) or an empty key fails the job; the key is never printed. */
const SECRET_CHECK_SCRIPT = [
  `if [ -z "\${${OPENROUTER_SECRET_NAME}:-}" ] || [ -z "\${HEAD_REPO:-}" ] || [ "$HEAD_REPO" != "\${BASE_REPO:-}" ]; then`,
  `  echo ${singleQuoted(`::error::${MISSING_KEY_MESSAGE}`)}`,
  '  exit 1',
  'fi',
  '',
].join('\n');

/** AC-16: the run identity from the event, read from env at run time. */
const RUN_META_SCRIPT =
  `node -e 'require("node:fs").writeFileSync("${RUN_META_FILE_NAME}", JSON.stringify({ ` +
  'commit_sha: process.env.DEVDIGEST_COMMIT_SHA, ' +
  'repository: process.env.DEVDIGEST_REPOSITORY, ' +
  "pr_number: Number(process.env.DEVDIGEST_PR_NUMBER) }))'\n";

const OPENROUTER_SECRET = `\${{ secrets.${OPENROUTER_SECRET_NAME} }}`;
const GITHUB_TOKEN = '${{ secrets.GITHUB_TOKEN }}';
const PR_NUMBER = '${{ github.event.pull_request.number }}';
const REPOSITORY = '${{ github.repository }}';

function canonicalTriggers(triggers: readonly string[]): CiTrigger[] {
  const unknown = triggers.filter((t) => !(CI_TRIGGERS as readonly string[]).includes(t));
  if (unknown.length > 0 || triggers.length === 0) {
    throw new Error('Workflow triggers must be one or more of opened, synchronize, reopened');
  }
  return CI_TRIGGERS.filter((t) => triggers.includes(t));
}

function checkedPostAs(postAs: string): CiPostAs {
  const found = CI_POST_AS.find((value) => value === postAs);
  if (!found) throw new Error('Post results as must be github_review, pr_comment or none');
  return found;
}

function checkedManifestPath(manifestPath: string): string {
  if (!MANIFEST_PATH.test(manifestPath)) throw new Error('The manifest path must be .devdigest/agents/<slug>.yaml');
  return manifestPath;
}

export function buildWorkflowDocument(input: BuildWorkflowInput): WorkflowDocument {
  const types = canonicalTriggers(input.triggers);
  const postAs = checkedPostAs(input.postAs);
  const manifestPath = checkedManifestPath(input.manifestPath);

  const steps: WorkflowStep[] = [
    { name: 'Checkout', uses: PINNED_ACTIONS.checkout, with: { 'persist-credentials': 'false' } },
    {
      name: 'Use DevDigest config from the base commit',
      id: BASE_CONFIG_STEP_ID,
      env: {
        BASE_SHA: '${{ github.event.pull_request.base.sha }}',
        [MANIFEST_ENV_VAR]: manifestPath,
        GITHUB_TOKEN,
      },
      run: BASE_CONFIG_SCRIPT,
    },
    {
      name: 'Check the OpenRouter key and fork',
      if: INSTALLED,
      env: {
        [OPENROUTER_SECRET_NAME]: OPENROUTER_SECRET,
        HEAD_REPO: '${{ github.event.pull_request.head.repo.full_name }}',
        BASE_REPO: REPOSITORY,
      },
      run: SECRET_CHECK_SCRIPT,
    },
    {
      name: 'Set up Node.js',
      if: INSTALLED,
      uses: PINNED_ACTIONS.setupNode,
      // setup-node v5+ caches npm by itself when package.json names npm; the job installs nothing.
      with: { 'node-version': NODE_VERSION, 'package-manager-cache': 'false' },
    },
    {
      name: 'Review',
      if: INSTALLED,
      env: {
        [OPENROUTER_SECRET_NAME]: OPENROUTER_SECRET,
        GITHUB_TOKEN,
        PR_NUMBER,
        DEVDIGEST_DIR,
        [MANIFEST_ENV_VAR]: manifestPath,
        DEVDIGEST_RESULT_PATH: RESULT_FILE_NAME,
        DEVDIGEST_POST_AS: postAs,
      },
      run: `node ${RUNNER_ENTRY}`,
    },
    {
      name: 'Write run metadata',
      if: `always() && ${INSTALLED}`,
      env: {
        DEVDIGEST_COMMIT_SHA: '${{ github.event.pull_request.head.sha }}',
        DEVDIGEST_REPOSITORY: REPOSITORY,
        DEVDIGEST_PR_NUMBER: PR_NUMBER,
      },
      run: RUN_META_SCRIPT,
    },
    {
      name: 'Upload result',
      if: `always() && ${INSTALLED}`,
      uses: PINNED_ACTIONS.uploadArtifact,
      with: {
        name: RESULT_ARTIFACT_NAME,
        path: `${RESULT_FILE_NAME}\n${RUN_META_FILE_NAME}`,
        'if-no-files-found': 'warn',
      },
    },
  ];

  return {
    name: CI_CHECK_NAME,
    on: { pull_request: { types } },
    permissions: { contents: 'read', 'pull-requests': 'write' },
    concurrency: { group: `devdigest-review-${PR_NUMBER}`, 'cancel-in-progress': true },
    jobs: {
      review: {
        name: CI_CHECK_NAME,
        'runs-on': 'ubuntu-latest',
        'timeout-minutes': JOB_TIMEOUT_MINUTES,
        steps,
      },
    },
  };
}
