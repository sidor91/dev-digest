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

/** The agent's "Fail CI on" level. */
export const CI_FAIL_ON = ['never', 'critical', 'warning', 'any'] as const;
export type CiFailOn = (typeof CI_FAIL_ON)[number];

/** The verdict of one CI run (AC-41). */
export type CiVerdict = 'running' | 'passed' | 'blocked' | 'error';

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
 * 2026-12-17 with `git ls-remote --tags https://github.com/actions/<name>`:
 * it is the commit of the named tag, the newest v4 release of each action.
 */
export const PINNED_ACTIONS = {
  /** actions/checkout v4.4.0 (the `v4` tag points to the same commit). */
  checkout: 'actions/checkout@11d5960a326750d5838078e36cf38b85af677262',
  /** actions/setup-node v4.4.0 (the `v4` tag points to the same commit). */
  setupNode: 'actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020',
  /** actions/upload-artifact v4.6.2 (the `v4` tag points to the same commit). */
  uploadArtifact: 'actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02',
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

/** Error reason of a collected run from a fork pull request (AC-40). */
export const FORK_ERROR_REASON = 'Fork pull request: secrets are not available';

// ---------------------------------------------------------------------------
// Collection budget (AC-35, AC-38)
// ---------------------------------------------------------------------------

export const COLLECTION_WINDOW_DAYS = 30;
export const COLLECTION_RUN_LIMIT = 50;
export const ARTIFACT_MAX_ENTRIES = 64;
export const ARTIFACT_MAX_UNCOMPRESSED_BYTES = 256 * 1024;
