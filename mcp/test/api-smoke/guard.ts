import { loadConfig } from '../../src/config.js';

// The API smoke suite ends with a review run. With a provider key that run costs
// money, so the suite runs only where it can be shown that there is none: in
// GitHub Actions, against an API that says it has no key of any kind.

type Env = Record<string, string | undefined>;

/** What `GET /settings/secrets-status` must name before its answer proves anything. */
const KEY_KINDS = ['openai', 'anthropic', 'openrouter', 'github'] as const;
const STATUS_TIMEOUT_MS = 10_000;

const refusal = (why: string): Error => new Error(`The API smoke suite refuses to run: ${why}`);

/** Why the suite must not run in this environment, or nothing when it may. */
export function environmentRefusal(env: Env): string | undefined {
  if (env.GITHUB_ACTIONS === 'true') return undefined;
  return 'GITHUB_ACTIONS is not "true". It runs only in GitHub Actions, because an API elsewhere may hold keys.';
}

/**
 * Why an answer of `GET /settings/secrets-status` does not prove that the API has
 * no keys, or nothing when it does.
 */
export function secretsRefusal(status: unknown): string | undefined {
  if (typeof status !== 'object' || status === null || Array.isArray(status)) {
    return 'the secrets status is not an object.';
  }
  const missing = KEY_KINDS.filter((kind) => !Object.hasOwn(status, kind));
  if (missing.length > 0) return `the secrets status does not name ${missing.join(', ')}.`;
  // Every value, so that a kind of key added to the API later counts too.
  const unproven = Object.entries(status).filter(([, configured]) => configured !== false);
  if (unproven.length > 0) {
    return `the secrets status is not false for ${unproven.map(([kind]) => kind).join(', ')}.`;
  }
  return undefined;
}

/**
 * Asks the API itself, not through MCP, and throws a refusal unless the answer
 * proves that it has no keys. It sends only `GET /settings/secrets-status`.
 */
export async function requireKeyless(apiUrl: string): Promise<void> {
  let status: unknown;
  try {
    const response = await fetch(`${apiUrl}/settings/secrets-status`, {
      redirect: 'error',
      // Covers the body as well as the headers.
      signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
    });
    if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
    status = await response.json();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw refusal(`the secrets status of the API could not be read (${detail}).`);
  }
  const why = secretsRefusal(status);
  if (why) throw refusal(why);
}

/**
 * The gate of the suite. Gives the API URL, or throws a refusal. Outside GitHub
 * Actions it throws before it sends anything.
 */
export async function admit(env: Env): Promise<string> {
  const why = environmentRefusal(env);
  if (why) throw refusal(why);
  let apiUrl: string;
  try {
    apiUrl = loadConfig(env).apiUrl;
  } catch (error) {
    throw refusal(error instanceof Error ? error.message : String(error));
  }
  await requireKeyless(apiUrl);
  return apiUrl;
}
