/** Fixed limits of the PR Brief (spec, Non-functional; plan D5, D6, D7, D9, D8). */

/** Tokens of the model input, system text included, counted with cl100k_base (AC-26). */
export const BRIEF_INPUT_TOKEN_BUDGET = 8000;
/** Deadline of the one model call. */
export const BRIEF_MODEL_TIMEOUT_MS = 90_000;
/** Output token cap of the one model call. */
export const BRIEF_MAX_OUTPUT_TOKENS = 2_000;
/** Risks kept after the output checks (AC-35). */
export const BRIEF_MAX_RISKS = 5;
/** Review focus items kept after the output checks (AC-35). */
export const BRIEF_MAX_FOCUS_ITEMS = 6;
/**
 * Extra wait, after the model deadline, for a timed-out call to settle before
 * the pull request may start a new generation (spec, Edge cases: a model call
 * times out).
 */
export const ABANDONED_CALL_GRACE_MS = 15_000;
/** Deadline of the linked issue read from GitHub. */
export const LINKED_ISSUE_READ_TIMEOUT_MS = 5_000;
/** How long server shutdown waits for running generations. */
export const CLOSE_WAIT_MS = 5_000;
