/**
 * Fixed values of the Export to CI feature (spec docs/specs/2026-12-17-export-to-ci).
 * Domain code may not import the shared contracts, so the closed sets and the
 * check name are repeated here; `server/test/ci-workflow.test.ts` pins them
 * equal to `@devdigest/shared`.
 */

/** Pull-request event types the workflow may start on, in canonical order (AC-11, AC-21). */
export const CI_TRIGGERS = ['opened', 'synchronize', 'reopened'] as const;
export type CiTrigger = (typeof CI_TRIGGERS)[number];

/** Where the runner posts its review (AC-22). */
export const CI_POST_AS = ['github_review', 'pr_comment', 'none'] as const;
export type CiPostAs = (typeof CI_POST_AS)[number];

/** The only provider the CI runner can call (spec AC-2). */
export const CI_PROVIDER = 'openrouter';

/** Whether an agent on this provider can be exported to CI (AC-2). */
export function isCiEligibleProvider(provider: string): boolean {
  return provider === CI_PROVIDER;
}

/** The agent's "Fail CI on" level. */
export const CI_FAIL_ON = ['never', 'critical', 'warning', 'any'] as const;
export type CiFailOn = (typeof CI_FAIL_ON)[number];

/** The verdict of one CI run (AC-41). */
export type CiVerdict = 'running' | 'passed' | 'blocked' | 'error';

/**
 * Stored reason of a run that ended with no result artifact (AC-39). The store
 * tells such a run from a real review by it (AC-52), so it is one constant.
 */
export const ARTIFACT_MISSING_REASON = 'The devdigest-result artifact is missing';

/** Name of the workflow, of its review job, and so of the pull request check (AC-17). */
export const CI_CHECK_NAME = 'DevDigest Review';

// ---------------------------------------------------------------------------
// Paths and file names in the target repository (AC-8, AC-16)
// ---------------------------------------------------------------------------

export const DEVDIGEST_DIR = '.devdigest';
export const AGENTS_DIR = '.devdigest/agents/';
export const SKILLS_DIR = '.devdigest/skills/';
export const MEMORY_PATH = '.devdigest/memory.jsonl';
export const RUNNER_DIR = '.devdigest/runner/';
export const RUNNER_ENTRY = '.devdigest/runner/index.js';
/** Also the workflow file name the collector lists runs for (AC-35). */
export const WORKFLOW_PATH = '.github/workflows/devdigest-review.yml';

/** Artifact uploaded by the workflow and downloaded by the collector (AC-16, AC-38). */
export const RESULT_ARTIFACT_NAME = 'devdigest-result';
/** The runner's result file (`CiResultArtifact`). */
export const RESULT_FILE_NAME = 'devdigest-result.json';
/** The run identity written by the workflow (`CiRunMeta`). */
export const RUN_META_FILE_NAME = 'devdigest-run.json';

/** Environment variable that names the manifest for the runner (plan decision D2). */
export const MANIFEST_ENV_VAR = 'DEVDIGEST_MANIFEST';
/** The only secret the workflow references by name (AC-13). */
export const OPENROUTER_SECRET_NAME = 'OPENROUTER_API_KEY';

// ---------------------------------------------------------------------------
// Workflow job (AC-14, AC-64)
// ---------------------------------------------------------------------------

export const JOB_TIMEOUT_MINUTES = 15;
export const NODE_VERSION = '22';

/**
 * External actions pinned to full commit SHAs (AC-14). Each SHA was checked on
 * 2026-12-17 with `git ls-remote --tags https://github.com/actions/<name>`: it
 * is the commit of the named tag (a lightweight tag, so no `^{}` entry), the
 * newest release of each action, and its `action.yml` says `runs.using: node24`.
 * The v4 releases used before run on node20, which GitHub removed from Actions
 * runners on 2026-09-23.
 */
export const PINNED_ACTIONS = {
  /** actions/checkout v7.0.1 (the `v7` tag points to the same commit). */
  checkout: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
  /** actions/setup-node v7.2.0 (the `v7` tag points to the same commit). */
  setupNode: 'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce',
  /** actions/upload-artifact v7.0.2 (the `v7` tag points to the same commit). */
  uploadArtifact: 'actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9',
} as const;

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

/** Printed when the key is missing or the pull request comes from a fork (AC-18). */
export const MISSING_KEY_MESSAGE =
  'OPENROUTER_API_KEY is not available. GitHub does not pass secrets to pull requests from forks. ' +
  'Add the secret under Settings → Secrets and variables → Actions, or review this pull request by hand.';

/** Printed when the base commit has no `.devdigest/` folder (AC-66). */
export const NOT_INSTALLED_NOTICE =
  'DevDigest is not installed on the base branch yet. Reviews start after the install pull request is merged.';

/**
 * Printed when the base commit has `.devdigest/` but not this agent's manifest
 * or the runner, as on a pull request that replaces or renames the agent (AC-66).
 */
export const AGENT_NOT_ON_BASE_NOTICE =
  'This DevDigest agent or its runner is not on the base branch yet. Reviews start after the install pull request is merged.';

/** Error reason of a collected run from a fork pull request (AC-40). */
export const FORK_ERROR_REASON = 'Fork pull request: secrets are not available';

// ---------------------------------------------------------------------------
// Collection budget (AC-35, AC-38)
// ---------------------------------------------------------------------------

export const COLLECTION_WINDOW_DAYS = 30;
export const COLLECTION_RUN_LIMIT = 50;
export const ARTIFACT_MAX_ENTRIES = 64;
export const ARTIFACT_MAX_UNCOMPRESSED_BYTES = 256 * 1024;
