/**
 * The PostgreSQL error inside a Drizzle query error. Drizzle wraps the
 * driver's error in `cause` (server INSIGHTS 2026-12-04), whose `code` is the
 * SQLSTATE and `constraint_name` the violated constraint.
 */
export interface PgErrorFields {
  code: string | undefined;
  constraint: string | undefined;
}

/** The SQLSTATE and constraint of a Drizzle query error; each undefined when absent or not a string. */
export function pgErrorOf(error: unknown): PgErrorFields {
  const cause = typeof error === 'object' && error !== null ? (error as { cause?: unknown }).cause : undefined;
  const fields = typeof cause === 'object' && cause !== null ? (cause as { code?: unknown; constraint_name?: unknown }) : {};
  return {
    code: typeof fields.code === 'string' ? fields.code : undefined,
    constraint: typeof fields.constraint_name === 'string' ? fields.constraint_name : undefined,
  };
}

/**
 * A new error, without a cause, that says `<action> failed` with only the
 * SQLSTATE and constraint. Drizzle's message lists every query parameter, and
 * the API's error handler sends and logs an unexpected error's message, so a
 * store that writes case diffs, prompts or findings rethrows this instead
 * (server INSIGHTS 2026-12-13).
 */
export function withoutQueryParameters(action: string, error: unknown): Error {
  const { code, constraint } = pgErrorOf(error);
  return new Error(`${action} failed (SQLSTATE ${code ?? 'unknown'}${constraint ? `, constraint ${constraint}` : ''})`);
}
