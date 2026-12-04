import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeApi } from '../fake-api.js';
import { cleanupAll, PKG_DIR, RawServer } from '../support/stdio.js';

// Runs the smoke suite in a child vitest. The child gets only the variables listed
// here, so GITHUB_ACTIONS of an outer CI job does not reach it, and its API is
// always a recording fake.

const VITEST = join(PKG_DIR, 'node_modules', 'vitest', 'vitest.mjs');
const CHILD_MS = 60_000;

const fakes: FakeApi[] = [];
afterEach(async () => {
  cleanupAll();
  await Promise.all(fakes.splice(0).map((api) => api.close()));
});

async function runSmokeSuite(env: Record<string, string>) {
  const api = new FakeApi().on('GET /settings/secrets-status', {
    json: { openai: false, anthropic: false, openrouter: false, github: false },
  });
  fakes.push(await api.start());
  const child = new RawServer(process.execPath, [VITEST, 'run', 'test/api-smoke/'], {
    cwd: PKG_DIR,
    env: {
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? '',
      NO_COLOR: '1',
      DEVDIGEST_API_URL: api.url,
      ...env,
    },
  });
  const exit = await child.waitForExit(CHILD_MS);
  expect(exit, 'the child vitest did not end').toBeDefined();
  return {
    code: exit!.code,
    output: child.stdout + child.stderr,
    sent: api.requests.map(({ method, path }) => `${method} ${path}`),
  };
}

describe('the API smoke suite as vitest runs it', { timeout: CHILD_MS + 10_000 }, () => {
  it.each([
    ['outside GitHub Actions', {}],
    ['in GitHub Actions', { GITHUB_ACTIONS: 'true' }],
  ] satisfies [string, Record<string, string>][])('is skipped and sends nothing without DEVDIGEST_API_SMOKE, %s', async (_where, env) => {
    const run = await runSmokeSuite(env);
    expect(run.sent).toEqual([]);
    expect(run.output).toMatch(/Tests\s+\d+ skipped/);
    expect(run.code, run.output).toBe(0);
  });

  it('fails with a refusal and sends nothing when enabled outside GitHub Actions', async () => {
    // CI alone is not enough, and the fake has no keys: only the place is wrong.
    const run = await runSmokeSuite({ DEVDIGEST_API_SMOKE: '1', CI: 'true' });
    expect(run.sent).toEqual([]);
    expect(run.code, run.output).not.toBe(0);
    expect(run.output).toMatch(/refus/i);
    expect(run.output).toContain('GITHUB_ACTIONS');
  });
});
