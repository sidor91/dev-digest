/**
 * Secret checks for the Export to CI feature. Shape patterns apply to
 * untrusted artifacts (AC-38); configured secret values apply to the
 * generated files (AC-58, plan decision D6). No function returns or logs the
 * matched text.
 *
 * Lifted from `origin/full-functionality:server/src/modules/ci/redact.ts`,
 * with the `sk-` pattern widened: the earlier `sk-[A-Za-z0-9]{16,}` did not
 * match OpenRouter keys (`sk-or-v1-<hex>`), Anthropic keys (`sk-ant-...`) or
 * OpenAI project keys (`sk-proj-...`), whose prefixes contain hyphens.
 */
const SECRET_SHAPES: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{20,}/, // OpenRouter, OpenAI and Anthropic API keys
  /\bgh[pousr]_[A-Za-z0-9]{36,}/, // GitHub classic, OAuth, user, server and refresh tokens
  /\bgithub_pat_[A-Za-z0-9_]{22,}/, // GitHub fine-grained token
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/, // AWS access key ID
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/, // PEM private key
  // A long opaque value assigned to a key-, token- or secret-named field.
  /(?:key|token|secret)["']?\s*[:=]\s*["']?[A-Za-z0-9+/_-]{24,}/i,
];

/** True when `text` contains a value shaped like a credential. */
export function looksLikeSecret(text: string): boolean {
  return SECRET_SHAPES.some((pattern) => pattern.test(text));
}

/**
 * True when any string in a JSON-like value, object keys included, looks like
 * a secret. Walks with an explicit stack, so hostile nesting depth cannot
 * overflow the call stack.
 */
export function hasSecretShapedValue(value: unknown): boolean {
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const item = pending.pop();
    if (typeof item === 'string') {
      if (looksLikeSecret(item)) return true;
    } else if (Array.isArray(item)) {
      for (const child of item) pending.push(child);
    } else if (item !== null && typeof item === 'object') {
      for (const [key, child] of Object.entries(item)) {
        if (looksLikeSecret(key)) return true;
        pending.push(child);
      }
    }
  }
  return false;
}

/** True when `text` contains one of the configured secret values verbatim; blank values never match. */
export function containsKnownSecret(text: string, values: readonly (string | null | undefined)[]): boolean {
  return values.some((value) => typeof value === 'string' && value.trim() !== '' && text.includes(value));
}
