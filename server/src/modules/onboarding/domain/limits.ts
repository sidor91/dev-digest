/** Fixed limits of the onboarding tour (plan decision 11). */

/** Files listed under Critical paths (AC-29). */
export const CRITICAL_PATH_COUNT = 5;
/** Files listed in the Guided reading path (AC-34). */
export const READING_PATH_LENGTH = 8;
/** Run files given to the model (AC-41). */
export const RUN_FILE_LIMIT = 30;
/** First tasks listed (AC-48). */
export const FIRST_TASK_LIMIT = 10;
/** Characters kept of a first task's text (AC-49). */
export const FIRST_TASK_TEXT_CHARS = 200;
/** Files scanned for TODO and FIXME markers. */
export const SCAN_MAX_FILES = 2000;
/** Larger files are skipped by the TODO and FIXME scan. */
export const SCAN_MAX_FILE_BYTES = 256 * 1024;
/** Total bytes the TODO and FIXME scan reads. */
export const SCAN_MAX_TOTAL_BYTES = 8 * 1024 * 1024;
/** Larger run files are skipped like unreadable ones. */
export const RUN_FILE_MAX_BYTES = 64 * 1024;
/** Characters of one run file sent to the model, cut before counting tokens. */
export const RUN_FILE_PROMPT_CHARS = 6000;
/** Token budget of the repository content sent to the model. */
export const MODEL_INPUT_TOKEN_BUDGET = 24000;
/** Deadline of the one model call. */
export const ONBOARDING_MODEL_TIMEOUT_MS = 120000;
/** Output token cap of the one model call. */
export const MODEL_MAX_OUTPUT_TOKENS = 4000;
/** Endpoint files given to the model, highest rank first; test files are dropped before the cut. */
export const PROMPT_ENDPOINT_FILE_LIMIT = 50;
/** Endpoints listed per endpoint file in the prompt. */
export const PROMPT_ENDPOINTS_PER_FILE = 10;
/** Characters kept of one endpoint string in the prompt. */
export const PROMPT_ENDPOINT_CHARS = 200;
/**
 * Extra wait, after the model deadline, for a timed-out call to settle before
 * its repository may start a new generation. The SDK aborts at the deadline,
 * so this only bounds a promise that never settles.
 */
export const ABANDONED_CALL_GRACE_MS = 15_000;
