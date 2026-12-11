#!/usr/bin/env node
// Runs the checks of the DevDigest packages that the current change touches.
//
//   node scripts/verify.mjs [--base <ref>] [--integration] [--all]
//
// Changed files are the staged, unstaged, and untracked files plus the
// commits since the merge base with --base (default: main). Each package's
// commands come from TESTING.md and its package.json. Each check's output
// goes to a log file in <tmpdir>/devdigest-verify-<pid>/; a failed check
// prints a short excerpt and the log path, and --verbose prints everything.
// The script installs nothing: a package without node_modules is reported as
// SETUP with the install command to run.
//
// Each check is killed (SIGKILL) and reported as FAIL when it runs longer
// than the timeout: --timeout <seconds>, else VERIFY_TIMEOUT_SECONDS, else
// 900 seconds (15 minutes).
//
// Exit codes: 0 all passed or skipped, 1 a check failed or timed out, 2 the
// script could not start, 3 a package is not installed and no check failed.
import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const USAGE = `Usage: scripts/verify.sh [--base <ref>] [--integration] [--all] [--verbose] [--timeout <seconds>]

  --base <ref>     compare committed changes with the merge base of <ref> (default: main)
  --integration    also run the server integration tests (needs Docker)
  --all            run every check, not only those of the changed packages
  --verbose        print every check's full output instead of logging it
  --timeout <s>    kill a check after <s> seconds (default: VERIFY_TIMEOUT_SECONDS or 900)
  -h, --help       show this help`;

export const DEFAULT_TIMEOUT_SECONDS = 900;

function parseSeconds(value, name) {
  if (!/^[0-9]+$/.test(value ?? '') || Number(value) <= 0) throw new Error(`${name} needs a whole number of seconds above 0`);
  return Number(value);
}

const baseRef = (value) => {
  if (value === undefined || value === '' || value.startsWith('-')) throw new Error('--base needs a ref');
  return value;
};

export function parseArgs(argv) {
  const options = { base: 'main', integration: false, all: false, verbose: false, timeout: null, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--integration') options.integration = true;
    else if (arg === '--all') options.all = true;
    else if (arg === '--verbose') options.verbose = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--base') {
      options.base = baseRef(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith('--base=')) {
      options.base = baseRef(arg.slice('--base='.length));
    } else if (arg === '--timeout') {
      options.timeout = parseSeconds(argv[i + 1], '--timeout');
      i += 1;
    } else if (arg.startsWith('--timeout=')) {
      options.timeout = parseSeconds(arg.slice('--timeout='.length), '--timeout');
    } else throw new Error(`unknown option "${arg}"`);
  }
  return options;
}

// The per-check timeout in seconds: --timeout, then VERIFY_TIMEOUT_SECONDS,
// then DEFAULT_TIMEOUT_SECONDS.
export function resolveTimeout(options, env = process.env) {
  if (options.timeout !== null && options.timeout !== undefined) return options.timeout;
  if (env.VERIFY_TIMEOUT_SECONDS !== undefined && env.VERIFY_TIMEOUT_SECONDS !== '') {
    return parseSeconds(env.VERIFY_TIMEOUT_SECONDS, 'VERIFY_TIMEOUT_SECONDS');
  }
  return DEFAULT_TIMEOUT_SECONDS;
}

// Package spec folders hold documents only, like the CI path filters
// (!<package>/specs/**). e2e/specs/ holds browser flows and is not listed.
const SPEC_ONLY = ['client/specs/', 'server/specs/', 'reviewer-core/specs/', 'mcp/specs/'];

const check = (cwd, command, needs, extra = {}) => ({ cwd, command, needs, ...extra });

// The server compiles against ../reviewer-core/src (server/tsconfig.json), so
// its checks need both packages installed, as in server-unit.yml.
const SERVER_NEEDS = ['server', 'reviewer-core'];

const CHECKS = {
  agentConfig: check('.', ['node', '--test', '.claude/agent-config.test.mjs'], []),
  hooks: check('.', ['node', '--test', '.claude/hooks/*.test.mjs'], []),
  scripts: check('.', ['node', '--test', 'scripts/*.test.mjs'], []),
  clientFormat: check('client', ['pnpm', 'format:check'], ['client']),
  clientLint: check('client', ['pnpm', 'lint'], ['client']),
  clientTypecheck: check('client', ['pnpm', 'typecheck'], ['client']),
  clientTest: check('client', ['pnpm', 'test'], ['client']),
  serverTypecheck: check('server', ['pnpm', 'typecheck'], SERVER_NEEDS),
  serverUnit: check('server', ['pnpm', 'exec', 'vitest', 'run', '--exclude', '**/*.it.test.ts'], SERVER_NEEDS),
  serverIntegration: check('server', ['pnpm', 'exec', 'vitest', 'run', '.it.test'], SERVER_NEEDS),
  coreTypecheck: check('reviewer-core', ['npm', 'run', 'typecheck'], ['reviewer-core']),
  coreTest: check('reviewer-core', ['npm', 'test'], ['reviewer-core']),
  architecture: check('.', ['node', 'server/architecture/check.mjs'], ['server', 'reviewer-core']),
  architectureTest: check('.', ['node', '--test', 'server/architecture/check.test.mjs'], ['server', 'reviewer-core']),
  e2eTypecheck: check('e2e', ['npm', 'run', 'typecheck'], ['e2e']),
  mcpTypecheck: check('mcp', ['npm', 'run', 'typecheck'], ['mcp'], { script: 'typecheck' }),
  mcpTest: check('mcp', ['npm', 'run', 'test'], ['mcp'], { script: 'test' }),
};

// Order in which checks run and are listed.
const ORDER = Object.keys(CHECKS);

// Every package area, for --all.
export const ALL_AREAS = ['client/', 'server/', 'reviewer-core/', 'e2e/', 'mcp/', '.claude/hooks/', 'scripts/'];

export function checksFor(files, { integration = false, existingDirs = [] } = {}) {
  const selected = new Set();
  const add = (...names) => names.forEach((name) => selected.add(name));
  const hasMcp = [...existingDirs].includes('mcp');

  for (const raw of files) {
    const file = raw.replace(/^\.\//, '');
    if (SPEC_ONLY.some((prefix) => file.startsWith(prefix)) || file.startsWith('.scratch/')) continue;
    if (file.startsWith('client/')) add('clientFormat', 'clientLint', 'clientTypecheck', 'clientTest');
    // Mirrors the paths: filters of .github/workflows/*.yml.
    if (file.startsWith('server/')) {
      add('serverTypecheck', 'serverUnit', 'architecture', 'architectureTest');
      if (integration) add('serverIntegration');
    }
    // reviewer-core.yml also runs for the shared types reviewer-core imports.
    if (file.startsWith('server/src/vendor/shared/')) add('coreTypecheck', 'coreTest');
    // server-unit.yml also runs for reviewer-core, which the server compiles against.
    if (file.startsWith('reviewer-core/')) {
      add('serverTypecheck', 'serverUnit', 'coreTypecheck', 'coreTest', 'architecture', 'architectureTest');
    }
    if (file.startsWith('e2e/')) add('e2eTypecheck');
    if (file.startsWith('mcp/') && hasMcp) add('mcpTypecheck', 'mcpTest');
    if (file.startsWith('.claude/') || file.startsWith('.codex/') || file === 'AGENTS.md' || file === 'CLAUDE.md') {
      add('agentConfig');
    }
    // The hook tests read role frontmatter, such as the hook commands.
    if (file.startsWith('.claude/hooks/') || /^\.claude\/agents\/[^/]+\.md$/.test(file)) add('hooks');
    if (file.startsWith('scripts/')) add('scripts');
    // A workflow file runs the checks of its own workflow.
    if (file === '.github/workflows/client.yml') add('clientFormat', 'clientLint', 'clientTypecheck', 'clientTest');
    if (file === '.github/workflows/server-unit.yml') add('serverTypecheck', 'serverUnit');
    if (file === '.github/workflows/server-integration.yml' && integration) add('serverIntegration');
    if (file === '.github/workflows/reviewer-core.yml') add('coreTypecheck', 'coreTest');
  }
  return ORDER.filter((name) => selected.has(name)).map((name) => ({ id: name, ...CHECKS[name] }));
}

// Notes about CI work this script does not do. Browser e2e (e2e-web.yml)
// needs the whole stack, so it is only mentioned.
export function notesFor(files) {
  const e2eWeb = files.some((raw) => {
    const file = raw.replace(/^\.\//, '');
    if (file.startsWith('client/specs/') || file.startsWith('server/specs/')) return false;
    return ['client/', 'server/', 'e2e/'].some((prefix) => file.startsWith(prefix)) || file === '.github/workflows/e2e-web.yml';
  });
  return e2eWeb ? ['browser e2e (e2e-web.yml) is not run; run ./scripts/e2e.sh when the change affects user journeys'] : [];
}

export const labelOf = (item) => `${item.cwd}: ${item.command.join(' ')}`;

function installHint(dir, exists) {
  if (exists(`${dir}/pnpm-lock.yaml`)) return `cd ${dir} && pnpm install --frozen-lockfile`;
  if (exists(`${dir}/package-lock.json`)) return `cd ${dir} && npm ci`;
  return `cd ${dir} && npm install`;
}

// Returns null when the check can run, or { status, reason } to report it
// without running. `exists` and `scripts` take repository-relative paths.
export function preflight(item, { exists, scripts }) {
  for (const dir of item.needs) {
    if (!exists(`${dir}/node_modules`)) {
      return { status: 'SETUP', reason: `${dir}/node_modules is missing; run \`${installHint(dir, exists)}\`` };
    }
  }
  if (item.script && !(item.script in (scripts(item.cwd) ?? {}))) {
    return { status: 'SKIP', reason: `no "${item.script}" script in ${item.cwd}/package.json` };
  }
  return null;
}

// 1 when a check failed, 3 when a package is not installed and nothing
// failed, otherwise 0.
export function exitCodeFor(results) {
  if (results.some((r) => r.status === 'FAIL')) return 1;
  if (results.some((r) => r.status === 'SETUP')) return 3;
  return 0;
}

const FAILURE_LINE = /not ok|FAIL|error TS\d+|Error:/;

// A short excerpt of a failed check's output: the lines that look like
// failures with `context` lines around them, or the last lines when none
// match. Never longer than maxLines.
export function summarizeFailure(output, { maxLines = 80, context = 2 } = {}) {
  const lines = output.replace(/\n$/, '').split('\n');
  if (lines.length <= maxLines) return lines.join('\n');
  const keep = new Set();
  lines.forEach((line, i) => {
    if (!FAILURE_LINE.test(line)) return;
    for (let j = Math.max(0, i - context); j <= Math.min(lines.length - 1, i + context); j += 1) keep.add(j);
  });
  if (keep.size === 0) return lines.slice(-maxLines).join('\n');
  const excerpt = [];
  let previous = -1;
  for (const i of [...keep].sort((a, b) => a - b)) {
    if (previous !== -1 && i !== previous + 1) excerpt.push('...');
    excerpt.push(lines[i]);
    previous = i;
  }
  return excerpt.slice(0, maxLines).join('\n');
}

// Runs one check. Without verbose, stdout and stderr go straight to
// <logDir>/<id>.log through a file descriptor, so output size is unbounded.
// The check is killed with SIGKILL after timeoutSeconds.
export function runCheck(item, { root, logDir, verbose, timeoutSeconds = DEFAULT_TIMEOUT_SECONDS }) {
  const [command, ...args] = item.command;
  const logPath = join(logDir, `${item.id}.log`);
  const limits = { cwd: join(root, item.cwd), timeout: timeoutSeconds * 1000, killSignal: 'SIGKILL' };
  const started = Date.now();
  let run;
  if (verbose) {
    run = spawnSync(command, args, { ...limits, stdio: 'inherit' });
  } else {
    const fd = openSync(logPath, 'w');
    try {
      run = spawnSync(command, args, { ...limits, stdio: ['ignore', fd, fd] });
    } finally {
      closeSync(fd);
    }
  }
  const seconds = (Date.now() - started) / 1000;
  const timedOut = run.error?.code === 'ETIMEDOUT';
  if (run.error && !timedOut) return { status: 'FAIL', seconds, reason: `cannot start ${command}: ${run.error.code ?? run.error.message}` };
  if (run.status === 0 && !timedOut) return { status: 'PASS', seconds };
  const how = timedOut ? `timed out after ${timeoutSeconds}s` : run.signal ? `signal ${run.signal}` : `exit ${run.status}`;
  if (verbose) return { status: 'FAIL', seconds, reason: how };
  return {
    status: 'FAIL',
    seconds,
    reason: `${how}; log ${logPath}`,
    excerpt: summarizeFailure(readFileSync(logPath, 'utf8')),
  };
}

const cell = (text) => String(text ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');

export function formatSummary(results) {
  if (results.length === 0) return 'No checks apply to the changed files.\n';
  const rows = results.map(
    (r) => `| ${cell(r.label)} | ${r.status} | ${Number(r.seconds ?? 0).toFixed(1)}s | ${cell(r.reason)} |`,
  );
  return ['| Check | Result | Time | Note |', '| --- | --- | --- | --- |', ...rows].join('\n') + '\n';
}

function git(root, args) {
  const result = spawnSync('git', ['-c', 'core.quotePath=false', ...args], { cwd: root, encoding: 'utf8' });
  if (result.error || result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.error?.message ?? result.stderr.trim()}`);
  }
  return result.stdout.split('\0').filter(Boolean);
}

export function changedFiles(root, base) {
  const mergeBase = git(root, ['merge-base', base, 'HEAD'])[0]?.trim();
  if (!mergeBase) throw new Error(`no merge base between ${base} and HEAD`);
  return [
    ...new Set([
      ...git(root, ['diff', '--name-only', '--no-renames', '-z', '--cached']),
      ...git(root, ['diff', '--name-only', '--no-renames', '-z']),
      ...git(root, ['ls-files', '--others', '--exclude-standard', '-z']),
      ...git(root, ['diff', '--name-only', '--no-renames', '-z', `${mergeBase}...HEAD`]),
    ]),
  ].sort();
}

function readScripts(root, dir) {
  try {
    return JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8')).scripts ?? {};
  } catch {
    return {};
  }
}

function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    process.stderr.write(`verify: ${error.message}\n\n${USAGE}\n`);
    return 2;
  }
  if (options.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }

  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  let timeoutSeconds;
  try {
    timeoutSeconds = resolveTimeout(options);
  } catch (error) {
    process.stderr.write(`verify: ${error.message}\n`);
    return 2;
  }
  let files;
  try {
    files = options.all ? ALL_AREAS : changedFiles(root, options.base);
  } catch (error) {
    process.stderr.write(`verify: ${error.message}\n`);
    return 2;
  }
  const existingDirs = ['mcp'].filter((dir) => existsSync(join(root, dir, 'package.json')));
  const checks = checksFor(files, { integration: options.integration, existingDirs });
  const exists = (path) => existsSync(join(root, path));

  process.stdout.write(
    options.all ? 'verify: running every check\n' : `verify: ${files.length} changed file(s) since the merge base with ${options.base}\n`,
  );
  const logDir = join(tmpdir(), `devdigest-verify-${process.pid}`);
  if (!options.verbose) mkdirSync(logDir, { recursive: true });
  const results = [];
  for (const item of checks) {
    const label = labelOf(item);
    const early = preflight(item, { exists, scripts: (dir) => readScripts(root, dir) });
    if (early) {
      results.push({ label, seconds: 0, ...early });
      continue;
    }
    if (options.verbose) process.stdout.write(`\n==> ${label}\n`);
    const result = runCheck(item, { root, logDir, verbose: options.verbose, timeoutSeconds });
    if (result.excerpt !== undefined) {
      process.stdout.write(`\n==> ${label}: ${result.status} (${result.reason})\n${result.excerpt}\n`);
    }
    results.push({ label, ...result });
  }

  process.stdout.write(`\n${formatSummary(results)}`);
  for (const note of notesFor(files)) process.stdout.write(`verify: note: ${note}\n`);
  const code = exitCodeFor(results);
  const count = (status) => results.filter((r) => r.status === status).length;
  if (code === 1) process.stdout.write(`verify: ${count('FAIL')} check(s) failed\n`);
  else if (code === 3) process.stdout.write(`verify: ${count('SETUP')} check(s) need a package install; run the install commands in the table\n`);
  else process.stdout.write('verify: all checks passed\n');
  return code;
}

const invoked = process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href;
if (invoked === import.meta.url) process.exitCode = main(process.argv.slice(2));


