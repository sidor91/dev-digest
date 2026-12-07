import { RUN_FILE_LIMIT, RUN_FILE_MAX_BYTES } from './limits.js';

/**
 * Run files of the onboarding tour (AC-41): the files at the tour commit that
 * say how to run the repository, in the root and in each folder one level
 * below it. Pure: the caller lists the tree and reads the chosen files.
 */

/** A regular file in the commit tree (symbolic links are not listed). */
export interface TreeFile {
  path: string;
  bytes: number;
}

export type RunFileKind = 'readme' | 'package_json' | 'compose' | 'makefile' | 'env_example';

/** A run file to read, with its folder (`""` for the root). */
export interface RunFileCandidate {
  path: string;
  folder: string;
  kind: RunFileKind;
}

/** Compose file names; the first one present in a folder is its compose file. */
export const COMPOSE_FILE_NAMES = ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml'] as const;
/** Makefile names; the first one present in a folder is its Makefile. */
export const MAKEFILE_NAMES = ['Makefile', 'makefile', 'GNUmakefile'] as const;
export const PACKAGE_JSON = 'package.json';
export const ENV_EXAMPLE = '.env.example';

/**
 * The run-file folder of a path: `""` for a root file, the folder name for a
 * file one level down, and null for anything deeper.
 */
export function runFolderOf(path: string): string | null {
  const parts = path.split('/');
  if (parts.length === 1) return '';
  if (parts.length === 2 && parts[0] !== '') return parts[0]!;
  return null;
}

/** Joins a run folder and a file name: `("", "Makefile")` → `Makefile`. */
export function inFolder(folder: string, name: string): string {
  return folder === '' ? name : `${folder}/${name}`;
}

function baseName(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? path : path.slice(slash + 1);
}

function byCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The run files to read, at most 30: root files first, then the folders one
 * level down in path order. Inside a folder: README files (a name starting
 * with `readme` in any case) by name, `package.json`, the first compose file
 * and the first Makefile found in their fixed name orders, then
 * `.env.example`. Files over `RUN_FILE_MAX_BYTES` are skipped before the
 * choice, as if they were missing.
 */
export function selectRunFiles(tree: readonly TreeFile[]): RunFileCandidate[] {
  const namesByFolder = new Map<string, Set<string>>();
  for (const { path, bytes } of tree) {
    if (bytes > RUN_FILE_MAX_BYTES) continue;
    const folder = runFolderOf(path);
    if (folder === null) continue;
    const names = namesByFolder.get(folder) ?? new Set<string>();
    names.add(baseName(path));
    namesByFolder.set(folder, names);
  }

  const folders = [...namesByFolder.keys()].sort((a, b) => (a === '' ? -1 : b === '' ? 1 : byCodeUnit(a, b)));
  const selected: RunFileCandidate[] = [];
  for (const folder of folders) {
    for (const candidate of runFilesOfFolder(folder, namesByFolder.get(folder)!)) {
      if (selected.length >= RUN_FILE_LIMIT) return selected;
      selected.push(candidate);
    }
  }
  return selected;
}

function runFilesOfFolder(folder: string, names: ReadonlySet<string>): RunFileCandidate[] {
  const file = (name: string, kind: RunFileKind): RunFileCandidate => ({ path: inFolder(folder, name), folder, kind });
  const files: RunFileCandidate[] = [...names]
    .filter((name) => name.toLowerCase().startsWith('readme'))
    .sort(byCodeUnit)
    .map((name) => file(name, 'readme'));
  if (names.has(PACKAGE_JSON)) files.push(file(PACKAGE_JSON, 'package_json'));
  const compose = COMPOSE_FILE_NAMES.find((name) => names.has(name));
  if (compose !== undefined) files.push(file(compose, 'compose'));
  const makefile = MAKEFILE_NAMES.find((name) => names.has(name));
  if (makefile !== undefined) files.push(file(makefile, 'makefile'));
  if (names.has(ENV_EXAMPLE)) files.push(file(ENV_EXAMPLE, 'env_example'));
  return files;
}

/**
 * The text of a run file that the model gets and the literal command check
 * reads (assumption A2): for `package.json` only its `scripts` object as
 * pretty JSON, or null (skip the file) when the JSON is invalid or has no
 * `scripts` object; any other run file unchanged.
 */
export function runFileText(path: string, raw: string): string | null {
  if (baseName(path) !== PACKAGE_JSON) return raw;
  const scripts = scriptsObject(raw);
  return scripts === null ? null : JSON.stringify(scripts, null, 2);
}

/** The `scripts` object of a package.json text, or null. */
export function scriptsObject(raw: string): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed)) return null;
  const scripts = parsed['scripts'];
  return isPlainObject(scripts) ? scripts : null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
