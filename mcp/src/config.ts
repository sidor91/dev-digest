export interface Config {
  readonly apiUrl: string;
}

const DEFAULT_API_URL = 'http://127.0.0.1:3001';

// Matched on the raw text: URL parsing would hide an empty query, fragment or
// credentials, and would rewrite other spellings of an address into loopback.
const LOOPBACK_ORIGIN = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\/?$/i;

export function loadConfig(env: Record<string, string | undefined>): Config {
  const value = env.DEVDIGEST_API_URL?.trim() || DEFAULT_API_URL;
  if (!LOOPBACK_ORIGIN.test(value) || !URL.canParse(value)) {
    // The value may contain credentials, so the message never repeats it.
    throw new Error(
      'DEVDIGEST_API_URL must be a loopback http origin such as http://127.0.0.1:3001, without credentials, path, query or fragment.',
    );
  }
  return { apiUrl: new URL(value).origin };
}
