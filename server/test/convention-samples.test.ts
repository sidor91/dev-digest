import { expect, it } from 'vitest';
import { MockGitClient } from '../src/adapters/mocks.js';
import { readSamples } from '../src/modules/conventions/infrastructure/samples.js';

const sha = 'a'.repeat(40);
const repo = { owner: 'fixture', name: 'config-selection' };

it('reserves a place for every available tool and prefers the closest config for higher-ranked sources', async () => {
  const ranked = Array.from({ length: 13 }, (_, index) => `packages/p${index}/src/main.ts`);
  const files = Object.fromEntries(ranked.flatMap((path, index) => [
    [path, 'export const main = true;'],
    [`packages/p${index}/tsconfig.json`, '{}'],
  ]));
  Object.assign(files, {
    'tsconfig.json': '{}',
    'packages/p0/src/tsconfig.json': '{"compilerOptions":{"strict":true}}',
    'eslint.config.mjs': 'export default [];',
    'packages/p11/.eslintrc.json': '{}',
    '.prettierrc.json': '{"semi":false}',
    'packages/p12/prettier.config.js': 'export default { semi: true };',
    'other/eslint.config.mjs': 'export default [];',
  });

  const sample = await readSamples(new MockGitClient({ head: sha, files }), async () => ranked, repo);

  expect(sample?.sha).toBe(sha);
  expect([...sample!.files.keys()]).toEqual([
    ...ranked.slice(0, 12),
    'packages/p11/.eslintrc.json',
    'packages/p0/src/tsconfig.json',
    '.prettierrc.json',
    ...Array.from({ length: 9 }, (_, index) => `packages/p${index}/tsconfig.json`),
  ]);
});

it('fills unused tool places without duplicates and skips empty configs', async () => {
  const ranked = ['packages/api/main.ts', 'packages/api/second.ts', 'packages/web/main.ts'];
  const configs = [
    'packages/api/tsconfig.json',
    'packages/tsconfig.base.json',
    'packages/web/tsconfig.json',
    'tsconfig.json',
  ];
  const files = Object.fromEntries([...ranked, ...configs].map((path) => [path, '{}']));
  files['packages/api/.eslintrc.json'] = ' ';
  files['packages/api/.prettierrc.json'] = '\0';
  const sample = await readSamples(new MockGitClient({ head: sha, files }), async () => ranked, repo);

  expect([...sample!.files.keys()]).toEqual([...ranked, ...configs]);
});

it('reserves a Prettier slot for package.json with a configuration and skips unrelated manifests', async () => {
  const ranked = Array.from({ length: 13 }, (_, index) => `packages/p${index}/src/main.ts`);
  const files = Object.fromEntries(ranked.flatMap((path, index) => [
    [path, 'export const main = true;'],
    [`packages/p${index}/tsconfig.json`, '{}'],
  ]));
  const manifest = '\uFEFF{\n  "name": "sample",\n  "prettier": { "semi": false }\n}\n';
  Object.assign(files, {
    'eslint.config.mjs': 'export default [];',
    'packages/p0/src/package.json': '{ malformed',
    'packages/p0/package.json': '{"devDependencies":{"prettier":"3.0.0"}}',
    'packages/p1/package.json': '{"prettier":false}',
    'package.json': manifest,
  });

  const sample = await readSamples(new MockGitClient({ head: sha, files }), async () => ranked, repo);

  expect([...sample!.files.keys()]).toEqual([
    ...ranked.slice(0, 12),
    'eslint.config.mjs',
    'packages/p0/tsconfig.json',
    'package.json',
    ...Array.from({ length: 9 }, (_, index) => `packages/p${index + 1}/tsconfig.json`),
  ]);
  expect(sample?.files.get('package.json')).toBe(manifest);
});
