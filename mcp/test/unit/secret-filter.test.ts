import { describe, expect, it } from 'vitest';
import { containsSecret } from '../../src/application/secret-filter.js';
import { recordedFindings } from '../fixtures/recorded-findings.js';

/*
 * Every sample that looks like a secret is synthetic and put together at run
 * time, so that no file holds one and repository secret scanning stays quiet.
 * Keep it that way: never paste a whole sample into this file.
 */
const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const LOWER = UPPER.toLowerCase();
const DIGITS = '0123456789';
const ALNUM = UPPER + LOWER + DIGITS;
const HEX = DIGITS + 'abcdef';

/** `length` characters of `alphabet`, the same on every run. */
const chars = (length: number, alphabet = ALNUM, offset = 7): string =>
  Array.from({ length }, (_, i) => alphabet[(i * 37 + offset) % alphabet.length]).join('');
/** URL-safe base64 characters, with a hyphen and an underscore inside. */
const urlSafe = (length: number): string => {
  const half = Math.floor(length / 2);
  return `${chars(half - 1)}-${chars(3, ALNUM, 11)}_${chars(length - half - 3, ALNUM, 23)}`;
};
const j = (...parts: string[]): string => parts.join('');

const pem = (label: string, newline = '\n'): string =>
  [
    j('-----', 'BEGIN ', label, '-----'),
    chars(64),
    chars(64, ALNUM, 19),
    j(chars(22, ALNUM, 3), '=='),
    j('-----', 'END ', label, '-----'),
  ].join(newline);
const KEY = ['PRIVATE', 'KEY'].join(' ');

const jwt = (): string => {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return [part({ alg: 'HS256', typ: 'JWT' }), part({ sub: '1234567890', iat: 1_700_000_000 }), urlSafe(43)].join('.');
};

/** A value that is no placeholder, for the assignment rules. */
const VALUE = j(chars(6), '!', chars(6, ALNUM, 41));

const slackNumbered = (prefix: string, tail: number) =>
  j(prefix, chars(12, DIGITS), '-', chars(12, DIGITS, 3), '-', chars(13, DIGITS, 5), '-', chars(tail, HEX));

const TOKENS: [string, string][] = [
  ...['p', 'o', 'u', 's', 'r'].map((t): [string, string] => [`GitHub gh${t} token`, j('gh', t, '_', chars(36))]),
  ['GitHub fine-grained token', j('github', '_pat_', chars(22), '_', chars(59, ALNUM, 13))],
  ['GitLab personal access token', j('gl', 'pat-', urlSafe(20))],
  ['npm token', j('np', 'm_', chars(36))],
  ['Slack bot token', j('xo', 'xb-', chars(12, DIGITS), '-', chars(13, DIGITS, 3), '-', chars(24))],
  ['Slack user token', slackNumbered(j('xo', 'xp-'), 32)],
  ['Slack access token', slackNumbered(j('xo', 'xa-2-'), 64)],
  ['Slack refresh token', slackNumbered(j('xo', 'xr-'), 64)],
  ['Slack session token', slackNumbered(j('xo', 'xs-'), 64)],
  ['Slack app token', j('xa', 'pp-1-A', chars(10, UPPER + DIGITS), '-', chars(13, DIGITS), '-', chars(64, HEX))],
  ...['sk', 'rk'].flatMap((kind) =>
    ['live', 'test'].map((mode): [string, string] => [`Stripe ${kind} ${mode} key`, j(kind, '_', mode, '_', chars(24))]),
  ),
  ['Stripe long secret key', j('sk', '_live_', chars(99))],
  ['OpenAI key', j('s', 'k-', chars(48))],
  ['OpenAI project key', j('s', 'k-proj-', urlSafe(156))],
  ['OpenAI service account key', j('s', 'k-svcacct-', urlSafe(100))],
  ['Anthropic API key', j('s', 'k-ant-api03-', urlSafe(93), 'AA')],
  ['Anthropic admin key', j('s', 'k-ant-admin01-', urlSafe(93), 'AA')],
  ['OpenRouter key', j('s', 'k-or-v1-', chars(64, HEX))],
  ['Google API key', j('AI', 'za', urlSafe(35))],
  ['AWS access key id', j('AK', 'IA', chars(16, UPPER + DIGITS))],
  ['AWS temporary access key id', j('AS', 'IA', chars(16, UPPER + DIGITS))],
  ['JWT', jwt()],
];

const PEMS: [string, string][] = [
  ...['', 'RSA ', 'EC ', 'DSA ', 'OPENSSH ', 'ENCRYPTED '].map((type): [string, string] => [
    `PEM ${type}private key`,
    pem(j(type, KEY)),
  ]),
  ['PGP private key block', pem(j('PGP ', KEY, ' BLOCK'))],
  ['PEM key with CRLF line ends', pem(KEY, '\r\n')],
  ['PEM key inside a string with escaped newlines', j('"', pem(KEY, '\\n'), '"')],
];

const bearer = j(chars(20), '.', chars(12, ALNUM, 5), '_', chars(8), '-', chars(6, ALNUM, 31));
const BEARERS: [string, string][] = [
  ['Bearer token', j('Bear', 'er ', bearer)],
  ['Authorization header', j('Authorization: Bear', 'er ', bearer)],
  ['curl header argument', j('curl -H "Authorization: Bear', 'er ', chars(40), '" https://api.example.com')],
  ['Bearer base64 token', j('Bear', 'er ', chars(20), '+', chars(10), '/', chars(10), '==')],
];

const credentialUrl = (scheme: string, user: string, password: string, rest: string): string =>
  j(scheme, ':', '//', user, ':', password, '@', rest);
const URLS: [string, string][] = [
  ['Postgres URL', credentialUrl('postgres', 'app', chars(16), 'db.internal:5432/app')],
  ['HTTPS URL', credentialUrl('https', 'deploy', chars(12), 'git.example.com/org/repo.git')],
  ['MongoDB SRV URL', credentialUrl('mongodb+srv', 'admin', chars(20), 'cluster0.example.net')],
  ['Redis URL', credentialUrl('redis', 'default', chars(24), '127.0.0.1:6379/0')],
  ['URL with a percent-encoded password', credentialUrl('amqp', 'worker', j(chars(5), '%40', chars(5)), 'mq:5672')],
  ['Redis URL with a password and no user name', credentialUrl('redis', '', chars(24), 'cache.internal:6379/0')],
];

const assign = (before: string, value: string, quote = '"', after = ''): string => j(before, quote, value, quote, after);

/** A single quote by name keeps this file from reading as an assignment itself. */
const SQ = "'";

const ASSIGNMENTS: [string, string][] = [
  ['a password variable', assign('password = ', VALUE)],
  ['a passwd variable', assign('passwd = ', VALUE, SQ)],
  ['a single-quoted token property', assign('token: ', VALUE, SQ)],
  ['a secret without spaces', assign('secret=', VALUE)],
  ['a private key variable', assign('private_key = ', VALUE)],
  ['a connection string', assign('connection_string = ', j('Server=db;Pwd=', VALUE))],
  ['an API key in JSON', assign('{"api_key": ', VALUE, '"', '}')],
  ['a password in compact JSON', assign('{"user":"a","password":', VALUE, '"', '}')],
  ['an upper-case env line', assign('DB_PASSWORD=', VALUE)],
  ['an exported env variable', assign('export GITHUB_TOKEN=', VALUE, SQ)],
  ['a YAML entry', assign('CLIENT_SECRET: ', VALUE)],
  ['a prefixed API key name', assign('STRIPE_API_KEY = ', VALUE)],
  ['a camel-case password name', assign('const dbPassword = ', VALUE, '"', ';')],
  ['a camel-case secret property', assign('  clientSecret: ', VALUE, SQ, ',')],
  ['an object member', assign('config.password = ', VALUE, '"', ';')],
  ['a value of exactly 8 characters', assign('password = ', chars(8))],
  ['a value with spaces', assign('password = ', j('correct ', 'horse ', 'battery'))],
  ['a value with punctuation', assign('password: ', j('p@', 'ss:w0', 'rd#1$'))],
  ['an apiKey property', assign('  apiKey: ', VALUE, SQ, ',')],
  ['a prefixed apiKey name', assign('const stripeApiKey = ', VALUE, '"', ';')],
  ['an upper-case APIKEY env line', assign('STRIPE_APIKEY=', VALUE)],
  ['an api-key member in JSON', assign('{"api-key": ', VALUE, '"', '}')],
  ['an x-api-key header in a headers object', assign(j('headers: { ', SQ, 'x-api-key', SQ, ': '), VALUE, SQ, ' }')],
  ['an x-api-key header in JSON', assign('{"x-api-key": ', VALUE, '"', '}')],
  ['a capitalised X-Api-Key header set by index', assign('headers["X-Api-Key"] = ', VALUE, '"', ';')],
  ['a privateKey property', assign('  privateKey: ', VALUE, SQ, ',')],
  ['a connectionString variable', assign('const connectionString = ', j('Server=db;Pwd=', VALUE), '"', ';')],
  ['a prefixed connection string name in JSON', assign('{"dbConnectionString": ', VALUE, '"', '}')],
];

const SECRETS: [string, string][] = [...TOKENS, ...PEMS, ...BEARERS, ...URLS, ...ASSIGNMENTS];

const CONTEXTS: [string, (secret: string) => string][] = [
  ['alone', (s) => s],
  ['mid-sentence', (s) => `The change adds ${s} to the settings, which should be removed.`],
  ['at the end of a sentence', (s) => `Rotate this one: ${s}.`],
  [
    'inside multi-line code',
    (s) => ['The diff shows:', '', '```ts', 'export const settings = {', `  ${s}`, '};', '```', 'Remove it.'].join('\n'),
  ],
];

describe('containsSecret: secrets', () => {
  describe.each(SECRETS)('%s', (_name, secret) => {
    it.each(CONTEXTS)('is found %s', (_context, place) => {
      expect(containsSecret(place(secret))).toBe(true);
    });
  });

  it('gives the same answer every time it is asked', () => {
    for (const [name, secret] of SECRETS) {
      const text = `before ${secret} after`;
      expect([containsSecret(text), containsSecret(text), containsSecret(secret)], name).toEqual([true, true, true]);
    }
  });

  it.each([
    ['a placeholder', 'password = "changeme"'],
    ['a short value', 'token: "abc"'],
    ['a bare prefix and Bearer prose', 'Keys start with sk_live_ and use Bearer authentication.'],
    ['a URL without credentials', 'See https://example.com:8443/docs first.'],
  ])('is found after %s', (_name, first) => {
    for (const [name, secret] of [ASSIGNMENTS[0]!, URLS[0]!, BEARERS[0]!, TOKENS[0]!]) {
      expect(containsSecret(`${first}\n${secret}`), name).toBe(true);
    }
  });

  it('is found at the end of a long text', () => {
    const text = `${'A perfectly ordinary line of review text.\n'.repeat(2_500)}${TOKENS[0]![1]}`;
    expect(containsSecret(text)).toBe(true);
  });
});

/** Placeholders that are at least 8 characters long, so that length alone does not excuse them. */
const PLACEHOLDERS = [
  '<your-token>',
  '<password>',
  '${DB_PASSWORD}',
  '{{ secret }}',
  '{{ secrets.TOKEN }}',
  'xxxxxxxx',
  'XXXXXXXXXXXXXXXX',
  '********',
  'changeme',
  'your-api-key',
  'REDACTED',
];
const SHAPES: [string, (value: string) => string][] = [
  ['a password variable', (v) => `password = "${v}"`],
  ['a single-quoted token property', (v) => `token: '${v}'`],
  ['an API key in JSON', (v) => `{"api_key": "${v}"}`],
  ['an upper-case env line', (v) => `DB_PASSWORD="${v}"`],
  ['an apiKey property', (v) => `apiKey: '${v}'`],
  ['an x-api-key header in JSON', (v) => `{"x-api-key": "${v}"}`],
  ['a privateKey property', (v) => `privateKey: "${v}"`],
  ['a connectionString variable', (v) => `connectionString = "${v}"`],
];

describe.each(SHAPES)('containsSecret: %s', (_name, shape) => {
  // The real value first shows that only the placeholder excuses the text.
  it.each(PLACEHOLDERS)('ignores the placeholder %s', (placeholder) => {
    expect(containsSecret(shape(VALUE))).toBe(true);
    expect(containsSecret(shape(placeholder))).toBe(false);
  });

  it.each(['', 'a', 'abc', 'hunter2', chars(7)])('ignores the short value %j', (value) => {
    expect(containsSecret(shape(chars(8)))).toBe(true);
    expect(containsSecret(shape(value))).toBe(false);
  });
});

const BARE_PREFIXES = [
  'sk_live_', 'sk_test_', 'rk_live_', 'rk_test_', 'ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_', 'github_pat_',
  'glpat-', 'npm_', 'xoxb-', 'xoxp-', 'xapp-', 'sk-', 'sk-proj-', 'sk-ant-', 'sk-or-v1-', 'AIza', 'AKIA', 'ASIA', 'eyJ',
];

const sha = (length: number, offset = 7) => chars(length, HEX, offset);
const uuid = [sha(8), sha(4, 3), sha(4, 5), sha(4, 9), sha(12, 11)].join('-');

const HARMLESS: [string, string][] = [
  ...BARE_PREFIXES.map((p): [string, string] => [`the bare prefix ${p}`, `Keys that start with ${p} must stay out of git.`]),
  ['the bare prefixes in a list', `We scan for ${BARE_PREFIXES.join(', ')} and similar.`],
  ['a full git SHA', `Fixed in commit ${sha(40)}.`],
  ['a short git SHA', `Reverts ${sha(7)} and ${sha(12, 5)}.`],
  ['an MD5 hash', `etag: "${sha(32)}"`],
  ['a sha256 digest', `image: node@sha256:${sha(64)}`],
  ['a bare 64-digit hash', `checksum = "${sha(64, 3)}"`],
  ['a lockfile integrity value', `integrity sha512-${chars(86)}==`],
  ['a UUID', `The run ${uuid} failed.`],
  ['a UUID in JSON', `{"run_id": "${uuid}"}`],
  ['hashed asset names', `dist/assets/index-DiwrgTda.js and main.${sha(10)}.chunk.css changed.`],
  ['a base64-like asset name', `public/${chars(32)}.woff2`],
  ['a slug with "sk-" inside a word', 'See docs/task-scheduling-and-retry-configuration-options.md.'],
  ['another slug with "sk-" inside a word', 'The risk-assessment-for-the-quarterly-release-process page is stale.'],
  ['npm settings', 'Set npm_config_registry and read npm_package_version.'],
  ['password in prose', 'The password is hashed before storage and never logged.'],
  ['secret and token in prose', 'Rotate the secret, revoke the token, then ask the user for a new password.'],
  ['an unquoted description', 'token: the value the client sends with each request'],
  ['a quoted field name', 'The "password" field must have at least 8 characters, and "token" is required.'],
  ['a type annotation', 'interface Login { password: string; token?: string; secret: Buffer }'],
  ['a function call', 'const token = await this.tokens.issue(user.id);'],
  ['a guard', "if (!password) throw new Error('missing credentials');"],
  ['another name that is assigned', 'const label = "Enter your password";'],
  ['longer names that start with a listed word', 'tokenizer: "cl100k_base", tokenType: "refresh-grant", secretName: "prod/database"'],
  ['Bearer authentication', 'The endpoint uses Bearer authentication.'],
  ['Bearer token', 'Send a Bearer token in the Authorization header.'],
  ['more Bearer prose', 'Bearer tokens expire. The Bearer scheme is a Bearer-based form of authorization.'],
  ['Bearer with angle brackets', 'Authorization: Bearer <token>'],
  ['Bearer with a variable', 'headers.Authorization = `Bearer ${token}`;'],
  ['a plain URL', 'See https://docs.github.com/en/rest/pulls?per_page=100#list.'],
  ['a loopback URL with a port', 'The API listens on http://127.0.0.1:3001/agents.'],
  ['a database URL without credentials', 'postgres://localhost:5432/devdigest'],
  ['a URL with a user and no password', 'git clone https://deploy@git.example.com/org/repo.git'],
  ['a port and a later at sign', 'http://localhost:5173/@vite/client and https://example.com:8443/find?email=dev@example.com'],
  ['a package URL', 'https://unpkg.com/react@18.2.0/umd/react.production.min.js'],
  ['an SSH remote', 'git@github.com:acme/payments-api.git'],
  ['e-mail addresses', 'Contact jane.doe+reviews@example.co.uk or ops@localhost.'],
  ['process.env', 'const apiKey = process.env.API_KEY;'],
  ['process.env by name', 'password: process.env["DB_PASSWORD"],'],
  ['other environment reads', "token = os.environ['API_TOKEN']\nsecret = os.getenv('SECRET_KEY')"],
  ['import.meta.env', 'const secret = import.meta.env.VITE_SECRET;'],
  ['a workflow expression', 'token: ${{ secrets.GITHUB_TOKEN }}'],
  ['a public key', j('-----', 'BEGIN PUBLIC KEY', '-----\n', chars(64), '\n-----', 'END PUBLIC KEY', '-----')],
  ['a certificate', j('-----', 'BEGIN CERTIFICATE', '-----\n', chars(64), '\n-----', 'END CERTIFICATE', '-----')],
  ['the words private key', 'Never commit a PRIVATE KEY or a private_key file.'],
  ['the new key names in prose', 'Set "apiKey", "privateKey" and "connectionString", then send the x-api-key header.'],
  [
    'environment reads into the new key names',
    'const stripeApiKey = process.env["STRIPE_APIKEY"];\nconst privateKey = process.env.PRIVATE_KEY;\n' +
      "headers['x-api-key'] = process.env['SERVICE_KEY'];\nconnectionString: process.env['DATABASE_URL'],",
  ],
  [
    'type annotations on the new key names',
    "interface Client { apiKey: string; privateKey?: KeyObject; connectionString: string | undefined; 'x-api-key': string }",
  ],
  [
    'short values for the new key names',
    `apiKey: "none", "api-key": "test", 'x-api-key': 'dummy', privateKey: 'rsa', connectionString: "memory"`,
  ],
  [
    'placeholders for the new key names',
    `{"x-api-key": "<your-api-key>", "apiKey": "your-api-key", "privateKey": "REDACTED", "connectionString": "\${DATABASE_URL}"}`,
  ],
  [
    'longer names that start with a new key name',
    'apiKeyHeader: "authorization", "x-api-key-id": "key-2024-01", privateKeyPath: "/etc/ssl/app.pem", ' +
      'connectionStringName: "primary-database"',
  ],
  ['an empty text', ''],
];

describe('containsSecret: harmless text', () => {
  it.each(HARMLESS)('%s', (_name, text) => {
    expect(containsSecret(text)).toBe(false);
  });
});

describe('containsSecret: the recorded findings', () => {
  it('has all six', () => {
    expect(recordedFindings.map((f) => f.kind)).toEqual(Array.from({ length: 6 }, () => 'secret_leak'));
  });

  it.each(recordedFindings.map((f, i) => [i + 1, f.title, f] as const))('%i. "%s" keeps its text', (_i, _title, f) => {
    for (const [field, text] of Object.entries(f)) expect(containsSecret(text), field).toBe(false);
    expect(containsSecret([f.file, f.title, f.rationale, f.suggestion].join('\n'))).toBe(false);
  });
});

/** About 100 KB each, built to make a careless pattern backtrack or rescan. */
const SIZE = 100_000;
const fill = (unit: string): string => unit.repeat(Math.ceil(SIZE / unit.length));
const PATHOLOGICAL: [string, string][] = [
  ['one long word', fill('a')],
  ['one long upper-case word', fill('A')],
  ['hyphens', fill('-')],
  ['hyphenated letters', fill('a-')],
  ['underscored letters', fill('a_')],
  ['dotted letters', fill('a.')],
  ['spaces after a key name', `password${fill(' ')}x`],
  ['spaces around an equals sign', `password${fill(' ').slice(0, SIZE / 2)}=${fill(' ').slice(0, SIZE / 2)}x`],
  ['an unclosed quoted value', `password="${fill('a')}`],
  ['an unclosed value of backslashes', `password="${fill('\\')}`],
  ['repeated key names', fill('token')],
  ['repeated openings of a value', fill('password="')],
  ['repeated PEM openings', fill('-----BEGIN ')],
  ['repeated JWT openings', fill('eyJ')],
  ['dotted JWT openings', fill('eyJa.')],
  ['repeated Bearer words', fill('Bearer ')],
  ['Bearer and spaces', `Bearer${fill(' ')}`],
  ['repeated key prefixes', fill('sk-')],
  ['a scheme with endless colons', `a://${fill('a:')}`],
  ['a scheme without an at sign', `a://u:${fill('a')}`],
  ['repeated schemes', fill('http://')],
  ['repeated e-mail-like text', fill('a:b/')],
  ['spaces after a header name', `x-api-key'${fill(' ')}x`],
  ['repeated halves of a hyphenated key name', fill('x-api-')],
  ['repeated new key names', fill('apiKey')],
  ['repeated openings of a header value', fill('x-api-key="')],
  ['an unclosed connection string', `connectionString="${fill('a;')}`],
];

describe('containsSecret: large input', () => {
  it.each(PATHOLOGICAL)('answers quickly for %s', (_name, text) => {
    expect(text.length).toBeGreaterThanOrEqual(SIZE);
    const started = performance.now();
    containsSecret(text);
    expect(performance.now() - started).toBeLessThan(500);
  });
});
