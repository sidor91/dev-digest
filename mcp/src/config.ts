export interface Config {
  readonly apiUrl: string;
  /** How long a call may wait for an active run. */
  readonly waitSeconds: number;
}

export const DEFAULT_WAIT_SECONDS = 100;
const MIN_WAIT_SECONDS = 10;
const MAX_WAIT_SECONDS = 600;

const DEFAULT_API_URL = 'http://127.0.0.1:3001';

// Matched on the raw text: URL parsing would hide an empty query, fragment or
// credentials, and would rewrite other spellings of an address into loopback.
const LOOPBACK_ORIGIN = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\/?$/i;

// Port 0 cannot be connected to. The others are the WHATWG Fetch "bad port" list:
// ports of other services, which a DevDigest API should never use. The client
// does not refuse them itself, so they are refused here.
const UNUSABLE_PORTS: ReadonlySet<number> = new Set([
  0, 1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95,
  101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179,
  389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587,
  601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061,
  6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
]);

export function loadConfig(env: Record<string, string | undefined>): Config {
  const value = env.DEVDIGEST_API_URL?.trim() || DEFAULT_API_URL;
  const url = LOOPBACK_ORIGIN.test(value) && URL.canParse(value) ? new URL(value) : undefined;
  // `port` is empty for the scheme default, 80.
  if (!url || UNUSABLE_PORTS.has(Number(url.port || 80))) {
    // The value may contain credentials, so the message never repeats it.
    throw new Error(
      'DEVDIGEST_API_URL must be a loopback http origin such as http://127.0.0.1:3001, without credentials, path, query or fragment, on a port that is neither 0 nor reserved for another service.',
    );
  }
  // `localhost` can resolve to ::1 while the API listens on 127.0.0.1 only.
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
  return { apiUrl: url.origin, waitSeconds: loadWaitSeconds(env) };
}

function loadWaitSeconds(env: Record<string, string | undefined>): number {
  const value = env.DEVDIGEST_MCP_WAIT_SECONDS?.trim() || String(DEFAULT_WAIT_SECONDS);
  // Plain digits only: Number also reads forms such as 1e2 and 0x64.
  const seconds = /^\d+$/.test(value) ? Number(value) : Number.NaN;
  if (!(seconds >= MIN_WAIT_SECONDS && seconds <= MAX_WAIT_SECONDS)) {
    throw new Error(
      `DEVDIGEST_MCP_WAIT_SECONDS must be a whole number of seconds from ${MIN_WAIT_SECONDS} to ${MAX_WAIT_SECONDS}.`,
    );
  }
  return seconds;
}
