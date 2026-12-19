import { describe, expect, it } from 'vitest';
import { pgErrorOf, withoutQueryParameters } from '../src/db/pg-error.js';

/**
 * The PostgreSQL error inside a Drizzle query error (server INSIGHTS
 * 2026-12-04) and an error that keeps only its SQLSTATE and constraint, since
 * Drizzle's message lists every query parameter (server INSIGHTS 2026-12-13).
 */

const SECRET = 'sk-live-REALLOOKING-0123456789';

/** A Drizzle query error as it reaches a store: the parameters in the message, the PostgreSQL error in `cause`. */
function drizzleError(cause: unknown): Error {
  return Object.assign(new Error(`Failed query: insert into "eval_cases" ... params: ${SECRET}`), { cause });
}

describe('pgErrorOf', () => {
  it('reads the SQLSTATE and constraint of the wrapped PostgreSQL error', () => {
    const error = drizzleError({ code: '23505', constraint_name: 'eval_cases_agent_name_lower_uq' });
    // Both fields come from `cause`.
    expect(pgErrorOf(error)).toEqual({ code: '23505', constraint: 'eval_cases_agent_name_lower_uq' });
  });

  it.each([
    { name: 'no cause', error: new Error('boom') },
    { name: 'a cause without fields', error: drizzleError({}) },
    { name: 'fields that are not strings', error: drizzleError({ code: 23505, constraint_name: null }) },
    { name: 'a thrown value that is not an object', error: 'boom' },
    { name: 'a thrown null', error: null },
  ])('reads no field from $name', ({ error }) => {
    // Without a string SQLSTATE or constraint, both are undefined.
    expect(pgErrorOf(error)).toEqual({ code: undefined, constraint: undefined });
  });
});

describe('withoutQueryParameters', () => {
  it('names the action, SQLSTATE and constraint and drops the query parameters', () => {
    const error = drizzleError({ code: '23514', constraint_name: 'eval_runs_trials_check' });

    const clean = withoutQueryParameters('Starting the eval run', error);

    // The new message holds only the action, the SQLSTATE and the constraint.
    expect(clean.message).toBe('Starting the eval run failed (SQLSTATE 23514, constraint eval_runs_trials_check)');
    // Nothing of the failed query is kept, not even as the cause.
    expect(JSON.stringify({ message: clean.message, cause: clean.cause, stack: clean.stack })).not.toContain(SECRET);
  });

  it('leaves out the constraint when the error has none', () => {
    // A failure such as a lost connection has a SQLSTATE but no constraint.
    expect(withoutQueryParameters('Saving the eval case', drizzleError({ code: '08006' })).message).toBe(
      'Saving the eval case failed (SQLSTATE 08006)',
    );
  });

  it('says "unknown" when the error has no SQLSTATE', () => {
    // An error that did not come from PostgreSQL has no SQLSTATE.
    expect(withoutQueryParameters('Promoting the agent configuration', new Error(SECRET)).message).toBe(
      'Promoting the agent configuration failed (SQLSTATE unknown)',
    );
  });
});
