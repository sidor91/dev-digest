/**
 * Failure reasons saved as `agent_runs.error` and shown to the user.
 *
 * A reason is always one of the fixed texts below, with the provider's HTTP
 * status added when the error carries one. It is never built from an error's
 * message, body or any other text: provider and database errors can hold API
 * keys, request or response bodies, prompt text and query parameters.
 */

/** Saved when the API finds a run left `queued` or `running` by an earlier process. */
export const INTERRUPTED_BY_RESTART = 'Interrupted by an API restart';

/** Saved for a run the user cancelled. */
export const CANCELLED_BY_USER = 'Cancelled by user';

/** Saved for every run of a launch whose pull request diff could not be loaded. */
export const FAILED_TO_LOAD_DIFF = 'Failed to load PR diff';

/** Saved for any failure that no other reason describes. */
export const REVIEW_FAILED = 'Review failed';

const API_KEY_MISSING = 'Provider API key missing';
const API_KEY_REJECTED = 'Provider rejected the API key';
const INSUFFICIENT_CREDIT = 'Insufficient provider credit';
const RATE_LIMITED = 'Provider rate limit reached';
const PROVIDER_UNAVAILABLE = 'Provider unavailable or timed out';
const FORMAT_MISMATCH = 'Model answer did not match the review format';

/** The text every LLM adapter throws when the answer fails the requested schema. */
const SCHEMA_FAILURE_TEXT = 'structured output failed schema validation';

/** Error names of a call timeout (`withTimeout`) and of the SDKs' connection failures. */
const UNAVAILABLE_ERROR_NAMES = new Set(['TimeoutError', 'APIConnectionTimeoutError', 'APIConnectionError']);

/** The safe reason for a failed agent run (AC-71, AC-72). */
export function failureReason(error: unknown): string {
  if (field(error, 'code') === 'config_error') return API_KEY_MISSING;
  if (isSchemaFailure(error)) return FORMAT_MISMATCH;
  const status = httpStatus(error) ?? httpStatus(field(error, 'cause'));
  if (status !== undefined) return `${reasonForStatus(status)} (HTTP ${status})`;
  if (isUnavailable(error) || isUnavailable(field(error, 'cause'))) return PROVIDER_UNAVAILABLE;
  return REVIEW_FAILED;
}

function reasonForStatus(status: number): string {
  if (status === 401 || status === 403) return API_KEY_REJECTED;
  if (status === 402) return INSUFFICIENT_CREDIT;
  if (status === 429) return RATE_LIMITED;
  if (status >= 500) return PROVIDER_UNAVAILABLE;
  return REVIEW_FAILED;
}

/** A numeric HTTP status from 100 to 599 on the value's own `status` field. */
function httpStatus(value: unknown): number | undefined {
  const status = field(value, 'status');
  return typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599 ? status : undefined;
}

/** The message is only tested for the adapters' fixed text, never copied. */
function isSchemaFailure(error: unknown): boolean {
  return error instanceof Error && error.message.includes(SCHEMA_FAILURE_TEXT);
}

function isUnavailable(value: unknown): boolean {
  return value instanceof Error && (UNAVAILABLE_ERROR_NAMES.has(value.name) || UNAVAILABLE_ERROR_NAMES.has(value.constructor.name));
}

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined;
}
