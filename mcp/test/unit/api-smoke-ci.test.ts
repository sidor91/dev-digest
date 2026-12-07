import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanupAll, PKG_DIR, tempDir } from '../support/stdio.js';

afterEach(cleanupAll);

const scripts = (): Record<string, string> =>
  (JSON.parse(readFileSync(join(PKG_DIR, 'package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts;

/**
 * Runs the `test:api` line in a shell where `npm` and `vitest` only write down how
 * they were called, so nothing is built or tested.
 */
function runTestApi(env: Record<string, string> = {}, failing?: 'npm' | 'vitest') {
  const script = scripts()['test:api'];
  expect(script, 'package.json has no test:api script').toBeDefined();
  const bin = tempDir('bin');
  const log = join(bin, 'calls.log');
  const stub = (name: string, body: string): void => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  for (const name of ['npm', 'vitest']) {
    stub(
      name,
      `echo "${name} $*|smoke=$DEVDIGEST_API_SMOKE|actions=$GITHUB_ACTIONS" >> "${log}"\nexit ${failing === name ? 1 : 0}`,
    );
  }
  stub('npx', 'exec "$@"');
  const run = spawnSync('/bin/sh', ['-c', script!], {
    cwd: tempDir(),
    env: { PATH: `${bin}:/usr/bin:/bin`, ...env },
    encoding: 'utf8',
  });
  const calls = existsSync(log)
    ? readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map((line) => {
          const [command, smoke, actions] = line.split('|');
          return { command: command!, smoke, actions };
        })
    : [];
  return { code: run.status, stderr: run.stderr, calls };
}

describe('npm run test:api', () => {
  it.each([
    ['unset', {}],
    ['0 in the caller', { DEVDIGEST_API_SMOKE: '0' }],
  ] satisfies [string, Record<string, string>][])('builds, then runs only test/api-smoke and enables it itself, with the switch %s', (_name, env) => {
    const { code, stderr, calls } = runTestApi(env);
    expect(code, stderr).toBe(0);
    expect(calls.map(({ command }) => command)).toEqual([
      'npm run build',
      expect.stringMatching(/^vitest run test\/api-smoke\/?$/),
    ]);
    expect(calls[1]!.smoke).toBe('smoke=1');
    // The script must not pretend to be CI.
    expect(calls[1]!.actions).toBe('actions=');
  });

  it('fails when the suite fails', () => {
    const { code, calls } = runTestApi({}, 'vitest');
    expect(calls).toHaveLength(2);
    expect(code).not.toBe(0);
  });

  it('runs no test after a failed build', () => {
    const { code, calls } = runTestApi({}, 'npm');
    expect(calls.map(({ command }) => command)).toEqual(['npm run build']);
    expect(code).not.toBe(0);
  });

  it('is the only script that enables the suite', () => {
    const enabling = Object.entries(scripts())
      .filter(([, line]) => line.includes('DEVDIGEST_API_SMOKE'))
      .map(([name]) => name);
    expect(enabling.filter((name) => name !== 'test:api')).toEqual([]);
  });
});

// Read as text, without a YAML library. Comment lines are dropped first.
const workflow = (): string =>
  readFileSync(join(PKG_DIR, '..', '.github', 'workflows', 'mcp.yml'), 'utf8')
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('#'))
    .join('\n');

/** The lines under a two-space key (a job or a trigger): up to the next line indented no deeper. */
function section(name: string): string {
  const lines = workflow().split('\n');
  const start = lines.indexOf(`  ${name}:`);
  expect(start, `.github/workflows/mcp.yml has no key ${name}`).toBeGreaterThan(-1);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^ {0,2}\S/.test(line));
  return rest.slice(0, end === -1 ? rest.length : end).join('\n');
}

describe('the path filters of the mcp workflow', () => {
  it.each(['push', 'pull_request'])('runs on %s for every path the package and its api-smoke job depend on', (trigger) => {
    const list = /^ {4}paths:\n((?: {6}- .*(?:\n|$))+)/m.exec(section(trigger))?.[1] ?? '';
    const listed = [...list.matchAll(/^ {6}- (['"]?)(.+?)\1 *$/gm)].map((match) => match[2]);
    const required = [
      'mcp/**',
      'server/src/**',
      'server/package.json',
      'server/pnpm-lock.yaml',
      'reviewer-core/src/**',
      '.github/workflows/mcp.yml',
      // api-smoke starts Postgres from the first and installs reviewer-core from the others.
      'docker-compose.yml',
      'reviewer-core/package.json',
      'reviewer-core/package-lock.json',
      // The compiler settings and path mappings of the two source trees.
      'server/tsconfig.json',
      'reviewer-core/tsconfig.json',
    ];
    expect(required.filter((path) => !listed.includes(path)), `paths missing from on.${trigger}`).toEqual([]);
  });
});

describe('the api-smoke job of the mcp workflow', () => {
  it('boots a seeded API and then runs npm run test:api in mcp/', () => {
    const block = section('api-smoke');
    const [head = '', ...steps] = block.split(/^\s*- (?=(?:name|uses|run|id|if|env|shell|working-directory):)/m);
    const stepWith = (pattern: RegExp): number => {
      const index = steps.findIndex((step) => pattern.test(step));
      expect(index, `no step matches ${pattern}`).toBeGreaterThan(-1);
      return index;
    };
    const position = (pattern: RegExp): number => {
      const at = block.search(pattern);
      expect(at, `the job lacks ${pattern}`).toBeGreaterThan(-1);
      return at;
    };
    const inDirectory = (index: number, directory: string): void => {
      expect(steps[index], `a step must run in ${directory}/`).toMatch(
        new RegExp(`working-directory:\\s*${directory}\\b|\\bcd ${directory}\\b`),
      );
    };

    const compose = position(/docker compose up/);
    const migrate = position(/db:migrate/);
    const seed = position(/db:seed/);
    const api = position(/src\/server\.ts|pnpm (?:run )?(?:start|dev)\b/);
    const smoke = position(/npm run test:api/);
    expect([compose, migrate, seed, api, smoke]).toEqual([compose, migrate, seed, api, smoke].sort((a, b) => a - b));

    inDirectory(stepWith(/pnpm install/), 'server');
    inDirectory(stepWith(/db:migrate/), 'server');
    inDirectory(stepWith(/db:seed/), 'server');
    // The API loads reviewer-core from source, so it needs that package's modules.
    const core = stepWith(/(?<!p)npm ci[\s\S]*reviewer-core|reviewer-core[\s\S]*(?<!p)npm ci/);
    expect(core).toBeLessThan(stepWith(/src\/server\.ts|pnpm (?:run )?(?:start|dev)\b/));

    const last = steps[stepWith(/npm run test:api/)]!;
    const stepDirectory = /working-directory:\s*(\S+)|\bcd (\S+)/.exec(last);
    const jobDirectory = /working-directory:\s*(\S+)/.exec(head);
    expect(stepDirectory?.[1] ?? stepDirectory?.[2] ?? jobDirectory?.[1]).toBe('mcp');
  });

  it('gives no job of the workflow a secret, a provider key or a GitHub token', () => {
    const text = workflow();
    expect(text).not.toMatch(/\$\{\{[^}]*\bsecrets\b/);
    expect(text).not.toMatch(/^\s*secrets:/m);
    expect(text).not.toMatch(/\bgithub\.token\b/);
    expect(text).not.toMatch(/\b(?:OPENAI_API_KEY|ANTHROPIC_API_KEY|OPENROUTER_API_KEY|GITHUB_TOKEN|GITHUB_PAT)\b/);
  });
});
