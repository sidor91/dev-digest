#!/usr/bin/env node
// PreToolUse guard for the spec-creator agent. Allows Write, Edit, and
// NotebookEdit only inside docs/prd/, docs/specs/, docs/adr/, and the specs/
// folder of a known package (client, server, reviewer-core, mcp) that already
// exists in this repository. It accepts only absolute paths to Markdown
// files, and protects templates, folder READMEs, settled ADRs, hidden files,
// and agent instruction files.
// Fails closed: any problem prints one reason to stderr and exits with 2.
import { lstatSync, readFileSync, realpathSync, writeSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

class Blocked extends Error {}

// Files that agent tools load as instructions; lower case for comparison.
const AGENT_INSTRUCTION_FILES = new Set(['claude.md', 'claude.local.md', 'agents.md']);

// Packages whose own specs/ folder holds single-package feature specs. e2e/specs/
// holds browser flows and is not listed. A listed specs/ folder counts only
// when it exists and is not itself a symlink, so the guard never creates a
// package. A symlink higher up (for example the package folder) makes the
// resolved target fall outside that specs/ folder, so the write is blocked
// unless the real path lands inside another allowed folder.
const SPEC_PACKAGES = ['client', 'server', 'reviewer-core', 'mcp'];

function block(reason) {
  throw new Blocked(reason);
}

function badInput(reason) {
  block(`spec-creator write guard could not check this write (${reason}); blocking.`);
}

function readInput() {
  let input;
  try {
    input = JSON.parse(readFileSync(0, 'utf8'));
  } catch {
    badInput('stdin is not valid JSON');
  }
  if (input === null || typeof input !== 'object') badInput('stdin is not a JSON object');
  return input;
}

function requestedPath(input) {
  const toolInput = input.tool_input;
  if (toolInput === null || typeof toolInput !== 'object') badInput('tool_input is missing');
  const path = toolInput.file_path ?? toolInput.notebook_path;
  if (path === undefined || path === null) badInput('file_path is missing');
  if (typeof path !== 'string' || path === '') badInput('file_path is not a non-empty string');
  if (path.includes('\0')) badInput('file_path contains a NUL byte');
  return path;
}

// Resolves symlinks in every existing part of the path. Parts that do not
// exist yet are appended as written; they contain no ".." or "." segments.
function canonicalPath(path) {
  const missing = [];
  let current = path;
  for (;;) {
    let exists = true;
    try {
      lstatSync(current);
    } catch (error) {
      if (error?.code !== 'ENOENT') badInput(`cannot inspect ${current}: ${error?.code ?? error}`);
      exists = false;
    }
    if (exists) {
      let real;
      try {
        real = realpathSync.native(current);
      } catch (error) {
        badInput(`cannot resolve ${current}: ${error?.code ?? error}`);
      }
      return missing.length === 0 ? real : join(real, ...missing.reverse());
    }
    const parent = dirname(current);
    if (parent === current) badInput(`no existing ancestor of ${path}`);
    missing.push(basename(current));
    current = parent;
  }
}

function isInside(folder, target) {
  const rel = relative(folder, target);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function packageSpecRoots(root) {
  return SPEC_PACKAGES.map((name) => join(root, name, 'specs')).filter((folder) => {
    try {
      return lstatSync(folder).isDirectory();
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return false;
      badInput(`cannot inspect ${folder}: ${error?.code ?? error}`);
    }
  });
}

function adrStatus(target) {
  let text;
  try {
    text = readFileSync(target, 'utf8');
  } catch (error) {
    badInput(`cannot read the existing ADR ${target}: ${error?.code ?? error}`);
  }
  return text.match(/^Status:[ \t]*(\S.*)$/im)?.[1].trim() ?? '';
}

function check() {
  const root = realpathSync.native(resolve(dirname(fileURLToPath(import.meta.url)), '../..'));
  const roots = { prd: join(root, 'docs', 'prd'), specs: join(root, 'docs', 'specs'), adr: join(root, 'docs', 'adr') };

  const input = readInput();
  const path = requestedPath(input);
  if (path.split('/').includes('..')) {
    block(`spec-creator does not accept paths with ".." segments. Blocked: ${path}.`);
  }
  // Write, Edit, and NotebookEdit send absolute paths; anything else, such as
  // "~/x.md" or a path relative to an unknown directory, is refused.
  if (!isAbsolute(path)) {
    block(`spec-creator requires an absolute file path. Blocked: ${path}.`);
  }
  const target = canonicalPath(resolve(path));

  const folder = [...Object.values(roots), ...packageSpecRoots(root)].find((candidate) => isInside(candidate, target));
  if (folder === undefined) {
    block(
      `spec-creator may write only inside docs/prd/, docs/specs/, docs/adr/, or an existing specs/ folder of ` +
        `${SPEC_PACKAGES.join(', ')} in ${root}. Blocked: ${target}. Return the content to the caller instead.`,
    );
  }

  const inner = relative(folder, target);
  if (
    inner.split(sep).some((segment) => segment.startsWith('.')) ||
    AGENT_INSTRUCTION_FILES.has(basename(target).toLowerCase())
  ) {
    block(`spec-creator may not write hidden files or agent instruction files. Blocked: ${target}.`);
  }

  if (extname(target).toLowerCase() !== '.md') {
    block(`spec-creator may write only Markdown (.md) files. Blocked: ${target}.`);
  }

  // Case-insensitive: APFS and other case-insensitive file systems treat
  // README.md and readme.md as the same file.
  if (basename(target).toLowerCase() === '_template.md' || inner.toLowerCase() === 'readme.md') {
    block(`spec-creator may not edit templates or folder READMEs; doc-writer owns them. Ask the caller. Blocked: ${target}.`);
  }

  if (folder === roots.adr) {
    let exists = true;
    try {
      lstatSync(target);
    } catch (error) {
      if (error?.code !== 'ENOENT') badInput(`cannot inspect ${target}: ${error?.code ?? error}`);
      exists = false;
    }
    if (exists) {
      const status = adrStatus(target);
      if (!/^proposed\b/i.test(status)) {
        block(
          `${target} is an ADR with status "${status || 'missing'}". spec-creator may edit only proposed ADRs. ` +
            'Write a new ADR with Supersedes and report the old one to the caller.',
        );
      }
    }
  }
}

let code = 0;
try {
  check();
} catch (error) {
  const reason =
    error instanceof Blocked
      ? error.message
      : `spec-creator write guard could not check this write (${error?.message ?? error}); blocking.`;
  try {
    writeSync(2, `${reason}\n`);
  } catch {
    // Exit 2 still blocks the write when stderr is unavailable.
  }
  code = 2;
}
process.exit(code);
