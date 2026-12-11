// Shared helpers for the PreToolUse write guards of project agents.
// Each guard names itself in its reasons, runs its own check, and fails
// closed: any problem prints one reason to stderr and exits with 2.
import { lstatSync, readFileSync, realpathSync, writeSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export class Blocked extends Error {}

export function block(reason) {
  throw new Blocked(reason);
}

// `guard` is a role name for a write guard, or { label, subject } for any
// other guard, for example { label: 'x Bash guard', subject: 'command' }.
function describeGuard(guard) {
  return typeof guard === 'string' ? { label: `${guard} write guard`, subject: 'write' } : guard;
}

export function badInput(guard, reason) {
  const { label, subject } = describeGuard(guard);
  block(`${label} could not check this ${subject} (${reason}); blocking.`);
}

// The repository root: two folders above .claude/hooks/, with symlinks and
// letter case resolved the same way as canonicalPath.
export function repoRoot(hookUrl) {
  return realpathSync.native(resolve(dirname(fileURLToPath(hookUrl)), '../..'));
}

export function readInput(guard) {
  let input;
  try {
    input = JSON.parse(readFileSync(0, 'utf8'));
  } catch {
    badInput(guard, 'stdin is not valid JSON');
  }
  if (input === null || typeof input !== 'object') badInput(guard, 'stdin is not a JSON object');
  return input;
}

export function requestedPath(guard, input) {
  const toolInput = input.tool_input;
  if (toolInput === null || typeof toolInput !== 'object') badInput(guard, 'tool_input is missing');
  const path = toolInput.file_path ?? toolInput.notebook_path;
  if (path === undefined || path === null) badInput(guard, 'file_path is missing');
  if (typeof path !== 'string' || path === '') badInput(guard, 'file_path is not a non-empty string');
  if (path.includes('\0')) badInput(guard, 'file_path contains a NUL byte');
  return path;
}

// Resolves symlinks in every existing part of the path. Parts that do not
// exist yet are appended as written; they contain no ".." or "." segments.
// Uses realpathSync.native, which returns the on-disk letter case on macOS.
export function canonicalPath(guard, path) {
  const missing = [];
  let current = path;
  for (;;) {
    let exists = true;
    try {
      lstatSync(current);
    } catch (error) {
      if (error?.code !== 'ENOENT') badInput(guard, `cannot inspect ${current}: ${error?.code ?? error}`);
      exists = false;
    }
    if (exists) {
      let real;
      try {
        real = realpathSync.native(current);
      } catch (error) {
        badInput(guard, `cannot resolve ${current}: ${error?.code ?? error}`);
      }
      return missing.length === 0 ? real : join(real, ...missing.reverse());
    }
    const parent = dirname(current);
    if (parent === current) badInput(guard, `no existing ancestor of ${path}`);
    missing.push(basename(current));
    current = parent;
  }
}

export function isInside(folder, target) {
  const rel = relative(folder, target);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

// Runs the check and exits: 0 to allow, 2 with one stderr reason to block.
export function runGuard(guard, check) {
  let code = 0;
  try {
    check();
  } catch (error) {
    const { label, subject } = describeGuard(guard);
    const reason =
      error instanceof Blocked ? error.message : `${label} could not check this ${subject} (${error?.message ?? error}); blocking.`;
    try {
      writeSync(2, `${reason}\n`);
    } catch {
      // Exit 2 still blocks the write when stderr is unavailable.
    }
    code = 2;
  }
  process.exit(code);
}
