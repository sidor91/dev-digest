/**
 * Synthetic secrets of different kinds for tests of what leaves the server. Each
 * is put together at run time, so that no file holds one. `core` is the random
 * part: no trace of it may appear in a result or a log.
 */
const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const ALNUM = `${UPPER}${UPPER.toLowerCase()}0123456789`;
const chars = (length: number, offset: number, alphabet = ALNUM): string =>
  Array.from({ length }, (_, i) => alphabet[(i * 37 + offset) % alphabet.length]).join('');
const j = (...parts: string[]): string => parts.join('');

export interface Secret {
  readonly text: string;
  readonly core: string;
}

const secret = (core: string, wrap: (core: string) => string): Secret => ({ text: wrap(core), core });

export const SECRETS = {
  github: secret(chars(36, 1), (c) => j('gh', 'p_', c)),
  anthropic: secret(chars(95, 2), (c) => j('s', 'k-ant-api03-', c)),
  aws: secret(chars(16, 3, `${UPPER}0123456789`), (c) => j('AK', 'IA', c)),
  stripe: secret(chars(24, 4), (c) => j('sk', '_live_', c)),
  bearer: secret(chars(40, 5), (c) => j('Bear', 'er ', c)),
  url: secret(chars(18, 6), (c) => j('postgres', ':', '//app:', c, '@db.internal/app')),
  assignment: secret(chars(18, 8), (c) => j('password = ', '"', c, '"')),
  pem: secret(chars(64, 9), (c) =>
    j('-----', 'BEGIN ', 'PRIVATE', ' KEY', '-----\n', c, '\n-----', 'END ', 'PRIVATE', ' KEY', '-----'),
  ),
} as const;
