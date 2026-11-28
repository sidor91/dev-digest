import { readdir, realpath } from 'node:fs/promises';
import { posix, resolve } from 'node:path';
import type { GitClient } from '@devdigest/shared/adapters';
import { readContainedFile } from '../../../platform/contained-read.js';
import type { Checkout } from '../application/conventions.js';

const CONFIGS = new Set([
  'eslint.config.js', 'eslint.config.mjs', 'eslint.config.cjs',
  'eslint.config.ts', 'eslint.config.mts', 'eslint.config.cts',
  '.eslintrc', '.eslintrc.js', '.eslintrc.cjs', '.eslintrc.json', '.eslintrc.yml', '.eslintrc.yaml',
  'tsconfig.json', 'tsconfig.base.json', 'tsconfig.build.json',
  'prettier.config.js', 'prettier.config.mjs', 'prettier.config.cjs',
  'prettier.config.ts', 'prettier.config.mts', 'prettier.config.cts',
  '.prettierrc', '.prettierrc.json', '.prettierrc.json5', '.prettierrc.yml', '.prettierrc.yaml',
  '.prettierrc.toml', '.prettierrc.js', '.prettierrc.mjs', '.prettierrc.cjs',
]);

export async function readSamples(
  git: Pick<GitClient, 'currentHead'>,
  getRankedPaths: () => Promise<string[]>,
  checkout: Checkout & { clonePath: string },
) {
  const repo = { owner: checkout.owner, name: checkout.name };
  const cloneRoot = await realpath(checkout.clonePath).catch(() => null);
  const sha = await git.currentHead(repo).catch(() => null);
  if (!cloneRoot || !sha || !/^[a-f0-9]{40}$/i.test(sha)) return null;

  const ranked = (await getRankedPaths()).slice(0, 12).filter(isCheckoutPath);
  const configs = await configPaths(cloneRoot, ranked);
  const paths = [...new Set([...ranked, ...configs])];
  const sampled = await Promise.all(paths.map(async (path) => {
    // Only ordinary checkout paths are candidates. A symlink could point at
    // Git metadata even when it stays inside the clone.
    const candidate = resolve(cloneRoot, path);
    if (await realpath(candidate).catch(() => null) !== candidate) return null;
    const content = await readContainedFile(cloneRoot, path, { maxBytes: 96 * 1024 });
    if (!content?.trim() || content.includes('\0')) return null;
    return [path, content.slice(0, 6_000)] as const;
  }));
  if (await git.currentHead(repo).catch(() => null) !== sha) return null;
  return {
    sha,
    files: new Map(sampled.filter((entry) => entry !== null)),
  };
}

function isCheckoutPath(path: string): boolean {
  return !path.includes('\\') && !path.includes(':') && path.split('/').every(
    (part) => part && part !== '.' && part !== '..' && part.toLowerCase() !== '.git',
  );
}

async function configPaths(cloneRoot: string, ranked: string[]) {
  // In a multi-package repo, package-level configs sit above ranked sources.
  const directories = new Set(['.']);
  for (const path of ranked) {
    for (let directory = posix.dirname(path); directory !== '.'; directory = posix.dirname(directory)) {
      directories.add(directory);
    }
  }
  const paths = await Promise.all([...directories].map(async (directory) => {
    const folder = resolve(cloneRoot, directory);
    if (await realpath(folder).catch(() => null) !== folder) return [];
    const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
    return entries
      .filter((entry) => entry.isFile() && CONFIGS.has(entry.name))
      .map((entry) => posix.join(directory, entry.name))
      .sort();
  }));
  return paths.flat().slice(0, 12);
}
