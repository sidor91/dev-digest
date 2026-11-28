import { posix } from 'node:path';
import type { GitClient } from '@devdigest/shared/adapters';
import type { Checkout } from '../application/conventions.js';

const PACKAGE_MANIFEST = 'package.json';

const CONFIG_NAMES_BY_TOOL = {
  eslint: [
    'eslint.config.js', 'eslint.config.mjs', 'eslint.config.cjs',
    'eslint.config.ts', 'eslint.config.mts', 'eslint.config.cts',
    '.eslintrc', '.eslintrc.js', '.eslintrc.cjs', '.eslintrc.json', '.eslintrc.yml', '.eslintrc.yaml',
  ].sort(),
  typescript: ['tsconfig.json', 'tsconfig.base.json', 'tsconfig.build.json'].sort(),
  prettier: [
    PACKAGE_MANIFEST,
    '.prettierrc', '.prettierrc.cjs', '.prettierrc.js', '.prettierrc.json', '.prettierrc.json5',
    '.prettierrc.mjs', '.prettierrc.toml', '.prettierrc.yaml', '.prettierrc.yml',
    'prettier.config.cjs', 'prettier.config.cts', 'prettier.config.js',
    'prettier.config.mjs', 'prettier.config.mts', 'prettier.config.ts',
  ],
};
const CONFIG_NAMES = Object.values(CONFIG_NAMES_BY_TOOL).flat().sort();

const SAMPLE_LIMIT = 12;
const MAX_FILE_BYTES = 96 * 1024;

export async function readSamples(
  git: Pick<GitClient, 'currentHead' | 'readFilesAt'>,
  getRankedPaths: () => Promise<string[]>,
  checkout: Pick<Checkout, 'owner' | 'name'>,
) {
  const repo = { owner: checkout.owner, name: checkout.name };
  const sha = await git.currentHead(repo).catch(() => null);
  if (!sha || !/^[a-f0-9]{40}$/i.test(sha)) return null;

  const ranked = (await getRankedPaths()).slice(0, SAMPLE_LIMIT).filter(isCheckoutPath);
  const options = { limit: SAMPLE_LIMIT, maxBytes: MAX_FILE_BYTES };
  try {
    const sources = await git.readFilesAt(repo, sha, ranked, options);
    const directories = configDirectories(ranked);
    const configOptions = { ...options, accept: isSupportedConfig };
    // Reserve each tool's most relevant file, then spend remaining places in source order.
    const preferredByTool = await Promise.all(Object.values(CONFIG_NAMES_BY_TOOL).map((names) =>
      git.readFilesAt(repo, sha, configPaths(directories, names), { ...configOptions, limit: 1 }),
    ));
    const preferred = new Map(preferredByTool.flatMap((files) => [...files]));
    const remainingPaths = configPaths(directories, CONFIG_NAMES).filter((path) => !preferred.has(path));
    const remaining = await git.readFilesAt(repo, sha, remainingPaths, {
      ...configOptions,
      limit: SAMPLE_LIMIT - preferred.size,
    });
    if (await git.currentHead(repo) !== sha) return null;

    const files = new Map([...sources, ...preferred, ...remaining].map(
      ([path, content]) => [path, content.slice(0, 6_000)],
    ));
    return { sha, files };
  } catch {
    return null;
  }
}

function isCheckoutPath(path: string): boolean {
  return !path.includes('\\') && !path.includes(':') && !path.includes('\0') && path.split('/').every(
    (part) => part && part !== '.' && part !== '..' && part.toLowerCase() !== '.git',
  );
}

function configDirectories(ranked: string[]) {
  const directories = new Set<string>();
  for (const path of ranked) {
    for (let directory = posix.dirname(path); directory !== '.'; directory = posix.dirname(directory)) {
      directories.add(directory);
    }
  }
  return [...directories, '.'];
}

function configPaths(directories: string[], names: string[]) {
  return directories.flatMap((directory) => names.map((name) => posix.join(directory, name)));
}

function isSupportedConfig(path: string, content: string): boolean {
  if (posix.basename(path) !== PACKAGE_MANIFEST) return true;
  let manifest: unknown;
  try {
    manifest = JSON.parse(content.replace(/^\uFEFF/, ''));
  } catch {
    return false;
  }
  if (!manifest || typeof manifest !== 'object' || !('prettier' in manifest)) return false;
  const config = manifest.prettier;
  if (typeof config === 'string') return config.trim().length > 0;
  return config !== null && typeof config === 'object' && !Array.isArray(config);
}
