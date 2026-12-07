import { inFolder } from './run-files.js';

/**
 * Targets that run files declare (AC-43): package scripts, Makefile targets,
 * and compose services, plus the package manager of a folder. Line-based
 * readers over untrusted repository text: no YAML or Make dependency and no
 * backtracking regular expressions.
 */

export type PackageManager = 'pnpm' | 'yarn' | 'bun' | 'npm';

/** Lockfiles in preference order when a folder has several (assumption A3). */
const LOCKFILES: readonly (readonly [string, PackageManager])[] = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
  ['package-lock.json', 'npm'],
];

/**
 * The package manager of a run folder: the lockfile in that folder, else the
 * lockfile in the root, else npm. With several lockfiles in one folder,
 * pnpm > yarn > bun > npm.
 */
export function packageManagerFor(folder: string, treePaths: Iterable<string>): PackageManager {
  const paths = new Set(treePaths);
  const lockedIn = (dir: string): PackageManager | null =>
    LOCKFILES.find(([name]) => paths.has(inFolder(dir, name)))?.[1] ?? null;
  return lockedIn(folder) ?? (folder === '' ? null : lockedIn('')) ?? 'npm';
}

/** The script names of a `scripts` text from `runFileText`; none when it is not a JSON object. */
export function packageScripts(scriptsText: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(scriptsText);
  } catch {
    return [];
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return [];
  return Object.keys(parsed);
}

function lines(text: string): string[] {
  return text.split('\n').map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
}

function unique(names: readonly string[]): string[] {
  return [...new Set(names)];
}

/**
 * Makefile rule targets: a line that starts at column 0 with `name[ name…]:`
 * where the colon is not part of an assignment (`:=`, `::=`) and the names
 * hold no `=`. Names starting with `.` (special targets such as `.PHONY`),
 * pattern rules (`%`), and variable references (`$`) are skipped. Recipe
 * lines start with a tab and are never targets.
 */
export function makefileTargets(text: string): string[] {
  const targets: string[] = [];
  for (const line of lines(text)) {
    if (line === '' || /^[\s#]/.test(line)) continue;
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const after = line.slice(colon + 1);
    if (after.startsWith('=') || after.startsWith(':=')) continue;
    const head = line.slice(0, colon);
    if (head.includes('=')) continue;
    for (const name of head.trim().split(/\s+/)) {
      if (name === '' || name.startsWith('.') || name.includes('%') || name.includes('$')) continue;
      targets.push(name);
    }
  }
  return unique(targets);
}

const SERVICE_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

/**
 * Compose service names: the keys one indent level below a top-level
 * `services:` line (a trailing comment is allowed), up to the next top-level
 * line. The first indented key sets the level; deeper lines are service
 * settings. A flow map such as `services: {}` declares no service. Keys may
 * be quoted.
 */
export function composeServices(text: string): string[] {
  const services: string[] = [];
  let inServices = false;
  let level: number | null = null;
  for (const line of lines(text)) {
    const content = line.trim();
    if (content === '' || content.startsWith('#')) continue;
    const indent = line.length - line.trimStart().length;
    if (indent === 0) {
      inServices = /^services:\s*(#.*)?$/.test(line);
      level = null;
      continue;
    }
    if (!inServices) continue;
    if (level === null) level = indent;
    if (indent !== level) continue;
    const name = serviceKey(content);
    if (name !== null) services.push(name);
  }
  return unique(services);
}

/** `postgres:`, `"redis":`, or `'web':` (optionally with an inline value) → the name. */
function serviceKey(content: string): string | null {
  const colon = content.indexOf(':');
  if (colon <= 0) return null;
  let key = content.slice(0, colon).trim();
  const quote = key[0];
  if ((quote === '"' || quote === "'") && key.length >= 2 && key.endsWith(quote)) key = key.slice(1, -1);
  return SERVICE_NAME.test(key) ? key : null;
}
