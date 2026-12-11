#!/usr/bin/env node
// Checks, before an /sdd run, that this Claude Code session can write where
// the run will write (.claude/skills/sdd/SKILL.md, stage 1):
//
// - start: the session started in the checkout it is in now. Role hooks run
//   "$CLAUDE_PROJECT_DIR"/.claude/hooks/..., and Claude Code sets that to the
//   folder the session started in; the desktop app also refuses Write and
//   Edit outside it. The start folder is the first `cwd` in the session's own
//   transcript.
// - hooks: every hook script that .claude/agents/*.md runs through
//   "$CLAUDE_PROJECT_DIR" exists under the start folder.
// - packages (--packages a,b): each named package folder has node_modules.
// - tools (--tools a,b): each named command is on PATH.
//
//   node scripts/sdd-preflight.mjs [--session <id>] [--project-dir <path>] [--packages <list>] [--tools <list>]
//
// Exit 0 when every check passes, 1 when one fails, 2 when it cannot run.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { checkSessionId, readLines, resolveSession } from './sdd-usage.mjs';

const USAGE = `Usage: node scripts/sdd-preflight.mjs [--session <id>] [--project-dir <path>] [--packages <list>] [--tools <list>]

  --session <id>        session to check (default: CLAUDE_CODE_SESSION_ID)
  --project-dir <path>  Claude Code project folder that holds the session transcript
  --packages <list>     comma-separated package folders that need node_modules, e.g. client,server
  --tools <list>        comma-separated commands that must be on PATH, e.g. agent-browser
  -h, --help            show this help`;

const NAME = /^[A-Za-z0-9._-]+$/;

function names(value, arg) {
  const list = value.split(',').map((item) => item.trim()).filter(Boolean);
  for (const item of list) if (!NAME.test(item)) throw new Error(`${arg} item "${item}" must contain only letters, digits, ".", "_", and "-"`);
  return list;
}

export function parseArgs(argv) {
  const options = { session: undefined, projectDir: undefined, packages: [], tools: [], help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
      continue;
    }
    if (!['--session', '--project-dir', '--packages', '--tools'].includes(arg)) throw new Error(`unknown option "${arg}"`);
    const value = argv[i + 1];
    if (value === undefined || value === '' || value.startsWith('-')) throw new Error(`${arg} needs a value`);
    if (arg === '--session') options.session = checkSessionId(value, '--session');
    if (arg === '--project-dir') options.projectDir = value;
    if (arg === '--packages') options.packages = names(value, arg);
    if (arg === '--tools') options.tools = names(value, arg);
    i += 1;
  }
  return options;
}

// The first `cwd` recorded in a session transcript: the folder it started in.
export function startFolder(transcript) {
  const entry = readLines(transcript).find((line) => typeof line.cwd === 'string' && line.cwd);
  return entry ? entry.cwd : null;
}

function gitTop(dir) {
  if (!existsSync(dir)) return null;
  const result = spawnSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  return result.status === 0 ? realpathSync.native(result.stdout.trim()) : null;
}

// Hook scripts that the project's role definitions run through $CLAUDE_PROJECT_DIR.
export function hookScripts(root) {
  const dir = join(root, '.claude', 'agents');
  if (!existsSync(dir)) return [];
  const found = new Set();
  for (const file of readdirSync(dir).filter((name) => name.endsWith('.md')).sort()) {
    const text = readFileSync(join(dir, file), 'utf8');
    for (const match of text.matchAll(/\$\{?CLAUDE_PROJECT_DIR\}?"?\/([\w./-]+)/g)) found.add(match[1]);
  }
  return [...found].sort();
}

function onPath(tool) {
  return spawnSync('sh', ['-c', 'command -v "$1"', 'sh', tool], { stdio: 'ignore' }).status === 0;
}

// Runs every check. cwd is the folder the run works in now.
export function runChecks({ transcript, cwd, packages = [], tools = [] }) {
  const checks = [];
  const top = gitTop(cwd);
  if (!top) return [{ name: 'start', ok: false, detail: `${cwd} is not inside a git checkout` }];

  const start = startFolder(transcript);
  const startTop = start ? gitTop(start) : null;
  if (!start) checks.push({ name: 'start', ok: false, detail: 'the transcript records no cwd' });
  else if (startTop !== top) {
    checks.push({
      name: 'start',
      ok: false,
      detail: `the session started in ${start} (checkout ${startTop ?? 'missing'}), but the run works in ${top}; role hooks and the app's write guard follow the start folder. Open a new session in ${top} from the app`,
    });
  } else checks.push({ name: 'start', ok: true, detail: `started in ${top}` });

  const hookRoot = startTop ?? start;
  for (const script of hookScripts(top)) {
    const ok = Boolean(hookRoot) && existsSync(join(hookRoot, script));
    checks.push({ name: 'hooks', ok, detail: ok ? `${script} found` : `${script} is missing under the start folder ${hookRoot ?? '(unknown)'}` });
  }
  for (const pkg of packages) {
    const ok = existsSync(join(top, pkg, 'node_modules'));
    checks.push({ name: 'packages', ok, detail: ok ? `${pkg}/node_modules present` : `${pkg}/node_modules missing; install ${pkg} from its lockfile` });
  }
  for (const tool of tools) {
    const ok = onPath(tool);
    checks.push({ name: 'tools', ok, detail: ok ? `${tool} on PATH` : `${tool} not found on PATH` });
  }
  return checks;
}

function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    process.stderr.write(`sdd-preflight: ${error.message}\n\n${USAGE}\n`);
    return 2;
  }
  if (options.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  try {
    if (!options.session && !process.env.CLAUDE_CODE_SESSION_ID) {
      throw new Error('no session: pass --session <id> or run inside a Claude Code session');
    }
    const { session, projectDir } = resolveSession(options, 'sdd-preflight');
    const checks = runChecks({
      transcript: join(projectDir, `${session}.jsonl`),
      cwd: process.cwd(),
      packages: options.packages,
      tools: options.tools,
    });
    for (const check of checks) process.stdout.write(`${check.ok ? 'PASS' : 'FAIL'} ${check.name}: ${check.detail}\n`);
    return checks.every((check) => check.ok) ? 0 : 1;
  } catch (error) {
    process.stderr.write(`sdd-preflight: ${error.message}\n`);
    return 2;
  }
}

const invoked = process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href;
if (invoked === import.meta.url) process.exitCode = main(process.argv.slice(2));
