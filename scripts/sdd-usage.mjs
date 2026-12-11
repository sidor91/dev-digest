#!/usr/bin/env node
// Sums the token usage of one Claude Code session by role, for /sdd runs.
//
//   node scripts/sdd-usage.mjs [--session <id>] [--project-dir <path>]
//
// Reads <project-dir>/<session>.jsonl (the main session) and
// <project-dir>/<session>/subagents/agent-*.jsonl, with the role and model
// from the agent-*.meta.json next to each. The default session is
// CLAUDE_CODE_SESSION_ID, the session Claude Code runs this command in. Without
// --project-dir, the script finds the folder under
// <CLAUDE_CONFIG_DIR or ~/.claude>/projects/ that holds <session>.jsonl.
// Without any session, it warns and uses the latest session of the project
// for the current directory (every non-alphanumeric character of the cwd
// replaced by "-"). Claude Code writes one transcript line per content block,
// so assistant messages are counted once per message.id. Codex sessions are
// not supported. Prints a Markdown table.
//
// Input-equivalent weighs the input-side tokens by their price relative to
// uncached input of the same model: input x 1 + cache write 5m x 1.25 +
// cache write 1h x 2 + cache write (unsplit) x 1.25 + cache read x 0.1. It
// compares token volume across roles and runs, not cost: models have
// different prices, so it is not a dollar figure. Output tokens are shown
// separately and not weighted. Compare the Input-equivalent and Output
// totals between runs, for example for the -30% token hypothesis of the
// /sdd workflow. A cache write whose usage has no 5m/1h split goes to the
// "Cache write (unsplit)" column, weighted like 5m, and the table says so.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const SESSION_ID = /^[A-Za-z0-9-]+$/;
const WEIGHTS = { input: 1, write5m: 1.25, write1h: 2, writeUnsplit: 1.25, read: 0.1 };

const USAGE = `Usage: node scripts/sdd-usage.mjs [--session <id>] [--project-dir <path>]

  --session <id>        session to report (default: CLAUDE_CODE_SESSION_ID; without it,
                        the latest session of the current directory's project, with a warning)
  --project-dir <path>  Claude Code project folder (default: the folder under
                        ~/.claude/projects that holds the session)
  -h, --help            show this help`;

export function projectKey(cwd) {
  return cwd.replace(/[^A-Za-z0-9]/g, '-');
}

export function checkSessionId(id, source) {
  if (!SESSION_ID.test(id)) throw new Error(`${source} must contain only letters, digits, and "-"`);
  return id;
}

export function parseArgs(argv) {
  const options = { session: undefined, projectDir: undefined, help: false };
  const names = { '--session': 'session', '--project-dir': 'projectDir' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg in names) {
      const value = argv[i + 1];
      if (value === undefined || value === '' || value.startsWith('-')) throw new Error(`${arg} needs a value`);
      options[names[arg]] = arg === '--session' ? checkSessionId(value, '--session') : value;
      i += 1;
    } else throw new Error(`unknown option "${arg}"`);
  }
  return options;
}

export function readLines(file) {
  const entries = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      entries.push(JSON.parse(line));
    } catch {
      // A partial or foreign line carries no usage.
    }
  }
  return entries;
}

export function readMeta(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

export function tokens(usage) {
  const n = (value) => (Number.isFinite(value) ? value : 0);
  const write = n(usage.cache_creation_input_tokens);
  const split = usage.cache_creation;
  return {
    input: n(usage.input_tokens),
    output: n(usage.output_tokens),
    write5m: split ? n(split.ephemeral_5m_input_tokens) : 0,
    write1h: split ? n(split.ephemeral_1h_input_tokens) : 0,
    writeUnsplit: split ? 0 : write,
    read: n(usage.cache_read_input_tokens),
  };
}

export const FIELDS = ['input', 'output', 'write5m', 'write1h', 'writeUnsplit', 'read'];

// Returns one row per role: main first, then subagent roles by name.
export function sessionUsage(projectDir, sessionId) {
  const mainFile = join(projectDir, `${sessionId}.jsonl`);
  if (!existsSync(mainFile)) throw new Error(`no transcript at ${mainFile}`);

  const sources = [{ role: 'main', agent: 'main', file: mainFile, skipSidechain: true }];
  const subDir = join(projectDir, sessionId, 'subagents');
  if (existsSync(subDir)) {
    for (const name of readdirSync(subDir).sort()) {
      const match = /^(agent-.+)\.jsonl$/.exec(name);
      if (!match) continue;
      const meta = readMeta(join(subDir, `${match[1]}.meta.json`));
      sources.push({ role: meta.agentType || 'unknown', agent: match[1], file: join(subDir, name), metaModel: meta.model });
    }
  }

  // message.id -> the last line seen for it, with the source it came from.
  const messages = new Map();
  for (const source of sources) {
    readLines(source.file).forEach((entry, index) => {
      if (entry?.type !== 'assistant' || !entry.message?.usage) return;
      if (source.skipSidechain && entry.isSidechain === true) return;
      const key = entry.message.id ?? `${source.file}#${index}`;
      messages.set(key, { source, entry });
    });
  }

  const rows = new Map();
  for (const { source, entry } of messages.values()) {
    let row = rows.get(source.role);
    if (!row) {
      row = { role: source.role, agentSet: new Set(), modelSet: new Set(), messages: 0, input: 0, output: 0, write5m: 0, write1h: 0, writeUnsplit: 0, read: 0 };
      rows.set(source.role, row);
    }
    row.agentSet.add(source.agent);
    const model = entry.message.model && entry.message.model !== '<synthetic>' ? entry.message.model : source.metaModel;
    if (model) row.modelSet.add(model);
    row.messages += 1;
    const t = tokens(entry.message.usage);
    for (const field of FIELDS) row[field] += t[field];
  }

  return [...rows.values()]
    .map(({ agentSet, modelSet, ...row }) => ({ ...row, agents: agentSet.size, models: [...modelSet].sort() }))
    .sort((a, b) => (a.role === 'main' ? -1 : b.role === 'main' ? 1 : a.role.localeCompare(b.role)));
}

// The project folder under projectsRoot that holds <sessionId>.jsonl, or null.
export function findSessionProject(projectsRoot, sessionId) {
  if (!existsSync(projectsRoot)) return null;
  for (const name of readdirSync(projectsRoot).sort()) {
    const dir = join(projectsRoot, name);
    if (existsSync(join(dir, `${sessionId}.jsonl`))) return dir;
  }
  return null;
}

export function latestSession(projectDir) {
  let best = null;
  for (const name of readdirSync(projectDir)) {
    if (!name.endsWith('.jsonl')) continue;
    const mtime = statSync(join(projectDir, name)).mtimeMs;
    if (!best || mtime > best.mtime) best = { id: name.slice(0, -'.jsonl'.length), mtime };
  }
  return best?.id ?? null;
}

const num = (value) => value.toLocaleString('en-US');
const total = (row) => FIELDS.reduce((sum, field) => sum + row[field], 0);
export const inputEquivalent = (row) => Math.round(Object.entries(WEIGHTS).reduce((sum, [field, weight]) => sum + row[field] * weight, 0));

export function formatTable(rows) {
  const header = '| Role | Agents | Models | Input | Output | Cache write 5m | Cache write 1h | Cache write (unsplit) | Cache read | Total | Input-equivalent |';
  const line = (role, agents, models, row) =>
    `| ${role} | ${agents} | ${models} | ${FIELDS.map((field) => num(row[field])).join(' | ')} | ${num(total(row))} | ${num(inputEquivalent(row))} |`;
  const sum = Object.fromEntries(FIELDS.map((field) => [field, rows.reduce((acc, row) => acc + row[field], 0)]));
  const agents = rows.reduce((acc, row) => acc + row.agents, 0);
  return [
    header,
    '| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...rows.map((row) => line(row.role, row.agents, row.models.join(', '), row)),
    line('**Total**', agents, '', sum),
  ].join('\n') + '\n' + (sum.writeUnsplit > 0
    ? `\nNote: ${num(sum.writeUnsplit)} cache-write tokens had no 5m/1h split; Input-equivalent weighs them like 5m writes (x 1.25).\n`
    : '');
}

// Resolves the session and its project folder from --session, --project-dir,
// CLAUDE_CODE_SESSION_ID, or the latest session of the cwd project (with a
// warning on stderr prefixed by `name`). Throws with a reason when none fits.
export function resolveSession(options, name) {
  const projectsRoot = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');
  const envSession = process.env.CLAUDE_CODE_SESSION_ID;
  let session = options.session ?? (envSession ? checkSessionId(envSession, 'CLAUDE_CODE_SESSION_ID') : undefined);
  let projectDir = options.projectDir;
  if (session && !projectDir) {
    projectDir = findSessionProject(projectsRoot, session);
    if (!projectDir) throw new Error(`no project folder in ${projectsRoot} holds ${session}.jsonl`);
  }
  projectDir ??= join(projectsRoot, projectKey(process.cwd()));
  if (!existsSync(projectDir)) throw new Error(`no Claude Code project folder at ${projectDir}`);
  if (!session) {
    session = latestSession(projectDir);
    if (!session) throw new Error(`no session transcripts in ${projectDir}`);
    process.stderr.write(
      `${name}: warning: no session given and CLAUDE_CODE_SESSION_ID is not set; using the latest session in ${projectDir}\n`,
    );
  }
  return { session, projectDir };
}

function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    process.stderr.write(`sdd-usage: ${error.message}\n\n${USAGE}\n`);
    return 2;
  }
  if (options.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  try {
    const { session, projectDir } = resolveSession(options, 'sdd-usage');
    const rows = sessionUsage(projectDir, session);
    process.stdout.write(`Session: ${session}\nProject folder: ${projectDir}\n\n${formatTable(rows)}`);
    return 0;
  } catch (error) {
    process.stderr.write(`sdd-usage: ${error.message}\n`);
    return 2;
  }
}

const invoked = process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href;
if (invoked === import.meta.url) process.exitCode = main(process.argv.slice(2));

