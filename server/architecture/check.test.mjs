import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const baseline = 'server/architecture/known-violations.json';
const agents = 'server/src/modules/agents';
const knownEdge =
  'application-dependencies server/src/modules/agents/service.ts -> server/src/db/client.ts';

function fixture(context) {
  const root = mkdtempSync(join(tmpdir(), 'devdigest-onion-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));

  function write(path, content) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }

  write(baseline, '[]');
  for (const script of ['check.mjs', 'rules.mjs']) {
    copyFileSync(fileURLToPath(new URL(script, import.meta.url)), join(root, 'server/architecture', script));
  }
  symlinkSync(fileURLToPath(new URL('../node_modules', import.meta.url)), join(root, 'server/node_modules'), 'junction');

  for (const [name, paths] of [
    ['server', { '@storage': ['./src/db/client.ts'] }],
    ['reviewer-core', {
      '@review-provider': ['./src/llm/provider.ts'],
      '@devdigest/shared/*': ['../server/src/vendor/shared/*'],
    }],
  ]) {
    write(name + '/package.json', '{"type":"module"}');
    write(name + '/tsconfig.json', JSON.stringify({ compilerOptions: { paths }, include: ['src/**/*.ts'] }));
  }

  write('server/src/db/client.ts', 'export type Db = { query: () => void };');
  write('server/src/vendor/shared/adapters.ts', 'export type LLMProvider = { complete: () => void };');
  write(agents + '/domain/agent.ts', 'export type AgentId = string;');
  write(agents + '/application/update.ts', "export type { AgentId } from '../domain/agent.js';");
  write('reviewer-core/src/review/run.ts', "export type { LLMProvider } from '@devdigest/shared/adapters';");

  function run(expected, ...args) {
    const result = spawnSync(process.execPath, [join(root, 'server/architecture/check.mjs'), ...args], {
      encoding: 'utf8',
    });
    assert.ifError(result.error);
    const output = result.stdout + result.stderr;
    assert.equal(result.status, expected, output);
    return output;
  }

  function git(...args) {
    return execFileSync(
      'git',
      ['-c', 'user.name=Architecture Test', '-c', 'user.email=test@example.invalid',
        '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args],
      { cwd: root, encoding: 'utf8' },
    ).trim();
  }

  return { write, run, git };
}

test('permits inward imports and existing debt, and rejects a new aliased type import or baseline addition', (context) => {
  const { write, run, git } = fixture(context);
  write(agents + '/service.ts', "export type { Db } from '@storage';");
  write(baseline, JSON.stringify([knownEdge]));
  git('init', '--quiet');
  git('add', baseline);
  git('commit', '--quiet', '-m', 'Record current violations');
  const base = git('rev-parse', 'HEAD');

  write('docs/only-change.md', '# Notes');
  assert.match(run(0, '--base', base), /1 known violations/);
  assert.match(run(1, '--base', ''), /Expected a full Git commit SHA/);

  write(agents + '/application/update.ts', "import type { Db } from '@storage'; export type Store = Db;");
  const newEdge = 'application-dependencies ' + agents + '/application/update.ts -> server/src/db/client.ts';
  assert.ok(run(1, '--base', base).includes(newEdge));

  write(baseline, JSON.stringify([knownEdge, newEdge]));
  assert.ok(run(1, '--base', base).includes('added-baseline-entry ' + newEdge));

  write(agents + '/application/update.ts', "export type { AgentId } from '../domain/agent.js';");
  write(agents + '/service.ts', 'export {};');
  write(baseline, JSON.stringify([knownEdge]));
  assert.ok(run(1, '--base', base).includes('remove-fixed-baseline-entry ' + knownEdge));
  write(baseline, '[]');
  assert.match(run(0, '--base', base), /0 known violations/);
});

test('detects reviewer-core adapter re-exports and type-only cycles', (context) => {
  const { write, run } = fixture(context);
  write('reviewer-core/src/llm/provider.ts', 'export class Provider {}');
  write('reviewer-core/src/review/barrel.ts', "export { Provider } from '@review-provider';");
  write(agents + '/domain/agent.ts', "export type { Version } from './version.js';");
  write(agents + '/domain/version.ts', "export type { AgentId } from './agent.js'; export type Version = number;");

  const output = run(1);
  assert.match(output, /application-dependencies reviewer-core\/src\/review\/barrel.ts -> reviewer-core\/src\/llm\/provider.ts/);
  assert.match(output, /no-circular-dependencies server\/src\/modules\/agents\/domain\/agent.ts -> server\/src\/modules\/agents\/domain\/version.ts/);
});

test('fails closed on unresolved imports, unclassified files, and invalid analysis configuration', (context) => {
  const { write, run } = fixture(context);
  write(agents + '/application/update.ts', "export { missing } from '../missing.js';");
  write(agents + '/unplaced.ts', 'export {};');

  const output = run(1);
  assert.match(output, /no-unresolved-imports .*application\/update.ts -> \.\.\/missing.js/);
  assert.match(output, /unclassified-source .*agents\/unplaced.ts/);

  write('server/tsconfig.json', '{"compilerOptions":');
  assert.match(run(1), /tsconfig.json.*error TS/);
});
