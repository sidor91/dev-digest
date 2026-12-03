export const WITHHELD_FINDING_TITLE = 'Possible secret. Open this finding in DevDigest Studio.';
export const WITHHELD_TEXT = 'Withheld: possible secret. Open DevDigest Studio.';
export const WITHHELD_PATH = '[withheld]';

// Content is matched against exact formats, so that a finding which only talks
// about secrets stays readable. This lowers the chance of passing a secret on,
// but cannot rule it out.
//
// Whole fields of any size are checked, so every pattern must stay linear: no
// unbounded run may be rescanned from each of its positions. No pattern here has
// the `g` or `y` flag, so `test` keeps no state between calls.
const SECRET_PATTERNS: readonly RegExp[] = [
  // PEM and PGP private keys. The header alone counts, as the block may be cut off.
  /-----BEGIN (?:[A-Z0-9]+ ){0,3}PRIVATE KEY/,
  // GitHub.
  /gh[pousr]_[A-Za-z0-9]{36,}/,
  /github_pat_\w{36,}/,
  // GitLab.
  /glpat-[\w-]{20,}/,
  // npm.
  /npm_[A-Za-z0-9]{36,}/,
  // Slack.
  /xox[abprs]-[A-Za-z0-9-]{20,}/,
  /xapp-\d-[A-Za-z0-9-]{20,}/,
  // Stripe.
  /(?<![A-Za-z0-9])[sr]k_(?:live|test)_[A-Za-z0-9]{16,}/,
  // OpenAI, Anthropic (`sk-ant-`) and OpenRouter (`sk-or-`). Not inside a word.
  /(?<![A-Za-z0-9])sk-[\w-]{20,}/,
  // Google.
  /AIza[\w-]{35}/,
  // AWS access key ids.
  /(?<![A-Za-z0-9])A[KS]IA[A-Z0-9]{16}(?![A-Za-z0-9])/,
  // JWT. It may only start where a run of its characters starts.
  /(?<![\w-])eyJ[\w-]{8,}\.[\w-]{3,}\.[\w-]{16,}/,
  // A Bearer credential. Shorter words are ordinary prose.
  /\bBearer\s+[\w.~+/-]{16,}/i,
  // A user name and password in a URL. Requiring one scheme character is enough.
  /[a-z0-9+.-]:\/\/[^\s/?#:@"<>]*:[^\s/?#@"<>]+@/i,
];

// A quoted value assigned to a name that ends with one of these words. The value
// is the first or the second group, by its kind of quote.
const ASSIGNMENT =
  /(?:password|passwd|secret|token|api[_-]?key|private_?key|connection_?string)["']?\]?\s*(?::=|=>|={1,3}|:)\s*(?:"([^"\\\n]*(?:\\.[^"\\\n]*)*)"|'([^'\\\n]*(?:\\.[^'\\\n]*)*)')/gi;
const MIN_ASSIGNED_LENGTH = 8;

/** Values that stand in for a secret. Each must make up the whole value. */
const PLACEHOLDERS: readonly RegExp[] = [
  /^<[^<>]*>$/,
  /^\$\{[^{}]*\}$/,
  /^\$?\{\{[^{}]*\}\}$/,
  /^\$[A-Z_][A-Z0-9_]*$/,
  /^(?:x+|\*+)$/i,
  /^(?:change[-_]?me|redacted)$/i,
  /^your(?:[-_ ][a-z]+)+$/i,
];

export function containsSecret(text: string): boolean {
  return SECRET_PATTERNS.some((pattern) => pattern.test(text)) || assignsSecret(text);
}

function assignsSecret(text: string): boolean {
  // `matchAll` works on a copy of the pattern, so no position is carried over.
  for (const [, doubleQuoted, singleQuoted] of text.matchAll(ASSIGNMENT)) {
    const value = doubleQuoted ?? singleQuoted ?? '';
    if (value.length >= MIN_ASSIGNED_LENGTH && !PLACEHOLDERS.some((pattern) => pattern.test(value))) return true;
  }
  return false;
}
