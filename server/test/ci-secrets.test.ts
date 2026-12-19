import { describe, it, expect } from 'vitest';
import { containsKnownSecret, hasSecretShapedValue, looksLikeSecret } from '../src/modules/ci/domain/secrets.js';

// AC-38: an artifact is rejected when any value matches a secret pattern.
// AC-58: generated files never carry a configured secret value.

const hex64 = 'a1b2c3d4'.repeat(8);

describe('looksLikeSecret', () => {
  it.each([
    ['OpenRouter key', `sk-or-v1-${hex64}`],
    ['OpenAI project key', 'sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz012345'],
    ['Anthropic key', 'sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz012345'],
    ['GitHub classic token', `ghp_${'A1b2C3d4E5'.repeat(4)}`],
    ['GitHub app token', `ghs_${'A1b2C3d4E5'.repeat(4)}`],
    ['GitHub fine-grained token', `github_pat_11ABCDEFG0${'x1Y2z3'.repeat(10)}`],
    ['AWS access key id', 'AKIAIOSFODNN7EXAMPLE'],
    ['PEM private key', '-----BEGIN RSA PRIVATE KEY-----\nMIIE...'],
    ['token assignment', 'token = "QWxhZGRpbjpvcGVuIHNlc2FtZQabcdef"'],
  ])('flags a %s inside other text', (_label, secret) => {
    expect(looksLikeSecret(`summary: found ${secret} in the log`)).toBe(true);
  });

  it.each([
    'Security Reviewer',
    'openrouter/anthropic/claude-sonnet',
    'Found 3 issues in src/task-runner-configuration.ts',
    'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678', // a commit SHA is not a secret
    'risk-assessment-of-the-session-handling',
  ])('does not flag ordinary text: %s', (text) => {
    expect(looksLikeSecret(text)).toBe(false);
  });
});

describe('hasSecretShapedValue', () => {
  it('finds a secret-shaped string anywhere in a nested JSON value', () => {
    expect(hasSecretShapedValue({ agent: 'a', notes: [{ deep: [1, null, `x sk-or-v1-${hex64}`] }] })).toBe(true);
  });

  it('also checks object keys', () => {
    expect(hasSecretShapedValue({ [`ghp_${'A1b2C3d4E5'.repeat(4)}`]: 1 })).toBe(true);
  });

  it('accepts a clean artifact', () => {
    expect(
      hasSecretShapedValue({ findings_count: 2, critical: 1, cost_usd: 0.01, agent: 'Security Reviewer', pr_number: 7 }),
    ).toBe(false);
  });

  it('walks very deep nesting without overflowing the stack', () => {
    let value: unknown = `sk-or-v1-${hex64}`;
    for (let i = 0; i < 200_000; i += 1) value = [value];
    expect(hasSecretShapedValue(value)).toBe(true);
  });
});

describe('containsKnownSecret', () => {
  it('finds a configured secret value verbatim', () => {
    expect(containsKnownSecret('system_prompt: use my-very-own-key-123', [undefined, 'my-very-own-key-123'])).toBe(
      true,
    );
  });

  it('ignores empty, blank and missing values', () => {
    expect(containsKnownSecret('any text', ['', '   ', null, undefined])).toBe(false);
  });
});
