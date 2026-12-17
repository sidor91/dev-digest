import { describe, it, expect } from 'vitest';
import OpenAI from 'openai';
import Anthropic from '@anthropic-ai/sdk';
import { failureReason } from '../src/modules/reviews/domain/failure-reason.js';
import { ConfigError, ExternalServiceError } from '../src/platform/errors.js';
import { TimeoutError } from '../src/platform/resilience.js';

/** Secret-looking text a provider error may carry in its message or body. */
const SECRET_KEY = 'sk-or-v1-0123456789abcdef0123456789abcdef';
const PROVIDER_BODY = { error: { message: `Invalid key ${SECRET_KEY}`, code: 402, prompt: 'diff --git a/x b/x' } };

/** An OpenAI SDK error as the SDK builds it from an HTTP response. */
function openAiError(status: number) {
  return OpenAI.APIError.generate(status, PROVIDER_BODY, `Request failed ${SECRET_KEY}`, {});
}

/** An Anthropic SDK error as the SDK builds it from an HTTP response. */
function anthropicError(status: number) {
  return Anthropic.APIError.generate(status, PROVIDER_BODY, `Request failed ${SECRET_KEY}`, {});
}

/** Every text that may appear in a failure reason (AC-71). */
const FIXED_REASONS = [
  'Provider API key missing',
  'Provider rejected the API key',
  'Insufficient provider credit',
  'Provider rate limit reached',
  'Provider unavailable or timed out',
  'Model answer did not match the review format',
  'Failed to load PR diff',
  'Interrupted by an API restart',
  'Review failed',
];
const SAFE_REASON = new RegExp(`^(${FIXED_REASONS.join('|')})( \\(HTTP \\d{3}\\))?$`);

describe('failureReason (AC-71, AC-72)', () => {
  it('names a missing provider key for a configuration error', () => {
    // A missing provider key is reported without the configuration message.
    expect(failureReason(new ConfigError('OPENAI_API_KEY is not configured'))).toBe('Provider API key missing');
  });

  it('recognises a configuration error by its code alone', () => {
    // An error-like value with the config_error code is a missing key.
    expect(failureReason({ code: 'config_error', message: 'OPENROUTER_API_KEY is not configured' }))
      .toBe('Provider API key missing');
  });

  it.each([
    [401, 'Provider rejected the API key (HTTP 401)'],
    [403, 'Provider rejected the API key (HTTP 403)'],
    [402, 'Insufficient provider credit (HTTP 402)'],
    [429, 'Provider rate limit reached (HTTP 429)'],
    [500, 'Provider unavailable or timed out (HTTP 500)'],
    [503, 'Provider unavailable or timed out (HTTP 503)'],
    [599, 'Provider unavailable or timed out (HTTP 599)'],
    [400, 'Review failed (HTTP 400)'],
    [404, 'Review failed (HTTP 404)'],
    [499, 'Review failed (HTTP 499)'],
  ])('maps an OpenAI SDK error with HTTP %i to its reason and status', (status, reason) => {
    // The provider's HTTP status picks the reason and is added to it.
    expect(failureReason(openAiError(status))).toBe(reason);
  });

  it('maps an Anthropic SDK overload error to an unavailable provider with its status', () => {
    // Anthropic's 529 "overloaded" is a server-side failure.
    expect(failureReason(anthropicError(529))).toBe('Provider unavailable or timed out (HTTP 529)');
  });

  it('reads the HTTP status from the error cause when the error itself has none', () => {
    const wrapped = new Error(`Review call failed: ${SECRET_KEY}`, { cause: openAiError(402) });
    // A status found on the cause is used like one on the error.
    expect(failureReason(wrapped)).toBe('Insufficient provider credit (HTTP 402)');
  });

  it.each([
    ['a string', '402'],
    ['a fraction', 402.5],
    ['below the HTTP range', 99],
    ['above the HTTP range', 600],
  ])('ignores a status that is %s', (_label, status) => {
    // Only an integer HTTP status from 100 to 599 counts as known.
    expect(failureReason(Object.assign(new Error(SECRET_KEY), { status }))).toBe('Review failed');
  });

  it.each([
    ['the OpenAI SDK connection timeout', new OpenAI.APIConnectionTimeoutError()],
    ['the OpenAI SDK connection error', new OpenAI.APIConnectionError({ message: `fetch failed ${SECRET_KEY}` })],
    ['the Anthropic SDK connection timeout', new Anthropic.APIConnectionTimeoutError()],
    ['the adapter call timeout', new TimeoutError(90_000)],
    ['a connection timeout on the cause', new Error('wrapped', { cause: new OpenAI.APIConnectionTimeoutError() })],
  ])('reports an unavailable provider for %s', (_label, error) => {
    // A timeout or connection failure has no HTTP status to add.
    expect(failureReason(error)).toBe('Provider unavailable or timed out');
  });

  it.each([
    ['OpenAI', new ExternalServiceError('OpenAI structured output failed schema validation', { raw: SECRET_KEY })],
    ['Anthropic', new ExternalServiceError('Anthropic structured output failed schema validation', { raw: SECRET_KEY })],
    ['OpenRouter', new Error('OpenRouter structured output failed schema validation for Review')],
  ])('reports a format mismatch for the %s adapter schema failure', (_label, error) => {
    // The model's answer is never copied into the reason.
    expect(failureReason(error)).toBe('Model answer did not match the review format');
  });

  it.each([
    ['a plain error', new Error('boom')],
    ['a database error with query parameters', new Error(`Failed query: insert into run_traces values ($1) params: ${SECRET_KEY}`)],
    ['a string', `provider said ${SECRET_KEY}`],
    ['undefined', undefined],
    ['null', null],
    ['a number', 42],
    ['an object without a status', { message: SECRET_KEY, body: PROVIDER_BODY }],
  ])('falls back to "Review failed" for %s', (_label, error) => {
    // Any other error gets the generic reason.
    expect(failureReason(error)).toBe('Review failed');
  });

  it.each([
    ['an OpenAI 402', openAiError(402)],
    ['an Anthropic 401', anthropicError(401)],
    ['a connection error', new OpenAI.APIConnectionError({ message: `${SECRET_KEY} ${JSON.stringify(PROVIDER_BODY)}` })],
    ['a plain error with a key and a JSON body', new Error(`${SECRET_KEY} ${JSON.stringify(PROVIDER_BODY)}`)],
    ['a schema failure', new Error(`OpenRouter structured output failed schema validation for Review ${SECRET_KEY}`)],
  ])('never copies text from %s into the reason', (_label, error) => {
    const reason = failureReason(error);
    // The reason is one fixed text with an optional HTTP status, and holds no key, body or prompt text.
    expect(reason).toMatch(SAFE_REASON);
    expect(reason).not.toContain('sk-');
    expect(reason).not.toContain('diff --git');
    expect(reason).not.toContain('{');
  });
});
