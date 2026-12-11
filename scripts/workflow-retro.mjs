#!/usr/bin/env node
// Collects the facts of one Claude Code multi-agent session for the
// Workflow Retro skill (.claude/skills/workflow-retro/SKILL.md, deep mode).
//
//   node scripts/workflow-retro.mjs [--session <id>] [--project-dir <path>] [--json]
//
// Reads the same transcripts as scripts/sdd-usage.mjs: <project-dir>/<session>.jsonl
// for the main session and <session>/subagents/agent-*.jsonl with their
// agent-*.meta.json (agentType, model, description). The session defaults to
// CLAUDE_CODE_SESSION_ID, as in sdd-usage.mjs.
//
// For the main session and each subagent it reports: start and end time,
// model, assistant messages and tokens (once per message.id), tool calls by
// tool (once per tool_use id, from assistant lines only, because request
// copies repeat them), failed tool calls by kind (hook, permission, command,
// other), follow-up SendMessage calls the main session sent to the agent, and
// the files it read with the Read tool or with cat, head, tail, sed, wc, nl,
// less, or more in Bash (a heuristic, see shellReads). Files read by two or
// more participants are listed as duplicate reads.
//
// Output holds counts, paths, roles, models, and the short descriptions of
// Agent calls, never prompt or message text, so it can go into a committed
// ledger. Prints Markdown, or JSON with --json.
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { join, posix } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  checkSessionId,
  FIELDS,
  formatTable,
  inputEquivalent,
  readLines,
  readMeta,
  resolveSession,
  sessionUsage,
  tokens,
} from './sdd-usage.mjs';

const USAGE = `Usage: node scripts/workflow-retro.mjs [--session <id>] [--project-dir <path>] [--json]

  --session <id>        session to analyze (default: CLAUDE_CODE_SESSION_ID; without it,
                        the latest session of the current directory's project, with a warning)
  --project-dir <path>  Claude Code project folder (default: the folder under
                        ~/.claude/projects that holds the session)
  --json                print JSON instead of Markdown
  -h, --help            show this help`;

export function parseArgs(argv) {
  const options = { session: undefined, projectDir: undefined, json: false, help: false };
  const names = { '--session': 'session', '--project-dir': 'projectDir' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--json') options.json = true;
    else if (arg in names) {
      const value = argv[i + 1];
      if (value === undefined || value === '' || value.startsWith('-')) throw new Error(`${arg} needs a value`);
      options[names[arg]] = arg === '--session' ? checkSessionId(value, '--session') : value;
      i += 1;
    } else throw new Error(`unknown option "${arg}"`);
  }
  return options;
}

const textOf = (content) =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((block) => (typeof block?.text === 'string' ? block.text : '')).join('\n')
      : '';

// Sorts a failed tool result by what stopped it.
export function classifyError(content) {
  const text = textOf(content);
  if (/hook error|hook blocked|blocked by .*hook/i.test(text)) return 'hook';
  if (/permission for this action was denied|doesn't want to proceed|auto mode classifier|permission denied/i.test(text)) {
    return 'permission';
  }
  if (/^Exit code \d+/.test(text.trimStart())) return 'command';
  return 'other';
}

const emptyErrors = () => ({ hook: 0, permission: 0, command: 0, other: 0 });
const emptyTokens = () => Object.fromEntries(FIELDS.map((field) => [field, 0]));

const SHELL_READERS = new Set(['cat', 'head', 'tail', 'sed', 'wc', 'nl', 'less', 'more']);

// Files a shell command reads with cat, head, tail, sed, wc, nl, less, or
// more, as absolute paths. A heuristic: quoted arguments (such as sed
// scripts), options, numbers, globs, variables, and anything after a
// redirect are skipped, and `cd <dir>` moves the base for later segments.
export function shellReads(command, cwd) {
  const found = [];
  let base = cwd || '/';
  const unquoted = command.replace(/'[^']*'|"[^"]*"/g, ' \u0000 ');
  for (const segment of unquoted.split(/&&|\|\||;|\||\n/)) {
    const words = segment.trim().split(/\s+/).filter(Boolean);
    if (words[0] === 'cd' && words[1] && !words[1].includes('\u0000')) {
      base = posix.resolve(base, words[1]);
      continue;
    }
    if (!SHELL_READERS.has(words[0])) continue;
    if (words[0] === 'sed' && words.some((word) => word.startsWith('-i'))) continue;
    for (const word of words.slice(1)) {
      if (/^[0-9]*[<>]/.test(word)) break;
      if (word.startsWith('-') || word.includes('\u0000') || /^\d+$/.test(word) || /[*?[$]/.test(word)) continue;
      if (!/[./]/.test(word)) continue;
      const path = posix.resolve(base, word);
      if (!found.includes(path)) found.push(path);
    }
  }
  return found;
}

const relative = (path, cwd) => (cwd && path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path);

// Reads one transcript file into the facts of one participant.
function readParticipant(file, { agent, skipSidechain }) {
  const messages = new Map();
  const toolUses = new Map();
  const results = new Map();
  let startedAt = null;
  let endedAt = null;
  let model = null;

  for (const entry of readLines(file)) {
    if (skipSidechain && entry?.isSidechain === true) continue;
    if (typeof entry?.timestamp === 'string') {
      if (!startedAt || entry.timestamp < startedAt) startedAt = entry.timestamp;
      if (!endedAt || entry.timestamp > endedAt) endedAt = entry.timestamp;
    }
    const content = entry?.message?.content;
    if (entry?.type === 'assistant') {
      if (entry.message?.usage) messages.set(entry.message.id ?? `#${messages.size}`, entry.message.usage);
      if (entry.message?.model && entry.message.model !== '<synthetic>') model = entry.message.model;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block?.type === 'tool_use' && block.id && !toolUses.has(block.id)) {
            toolUses.set(block.id, { name: block.name, input: block.input ?? {}, cwd: entry.cwd });
          }
        }
      }
    } else if (entry?.type === 'user' && Array.isArray(content)) {
      for (const block of content) {
        if (block?.type === 'tool_result' && block.tool_use_id && !results.has(block.tool_use_id)) {
          results.set(block.tool_use_id, block);
        }
      }
    }
  }

  const sum = emptyTokens();
  for (const usage of messages.values()) {
    const t = tokens(usage);
    for (const field of FIELDS) sum[field] += t[field];
  }
  const toolCalls = {};
  const reads = [];
  const sentTo = [];
  for (const use of toolUses.values()) {
    toolCalls[use.name] = (toolCalls[use.name] ?? 0) + 1;
    if (use.name === 'Read' && typeof use.input.file_path === 'string') reads.push(relative(use.input.file_path, use.cwd));
    if (use.name === 'Bash' && typeof use.input.command === 'string') {
      for (const path of shellReads(use.input.command, use.cwd)) reads.push(relative(path, use.cwd));
    }
    if (use.name === 'SendMessage' && typeof use.input.to === 'string') sentTo.push(use.input.to);
  }
  const toolErrors = emptyErrors();
  for (const block of results.values()) if (block.is_error === true) toolErrors[classifyError(block.content)] += 1;

  return {
    agent,
    model,
    startedAt,
    endedAt,
    durationMs: startedAt && endedAt ? Date.parse(endedAt) - Date.parse(startedAt) : 0,
    messages: messages.size,
    tokens: { ...sum, inputEquivalent: inputEquivalent(sum) },
    toolCalls,
    toolErrors,
    reads,
    sentTo,
  };
}

export function analyzeSession(projectDir, sessionId) {
  const mainFile = join(projectDir, `${sessionId}.jsonl`);
  if (!existsSync(mainFile)) throw new Error(`no transcript at ${mainFile}`);
  const main = readParticipant(mainFile, { agent: 'main', skipSidechain: true });

  const agents = [];
  const subDir = join(projectDir, sessionId, 'subagents');
  if (existsSync(subDir)) {
    for (const name of readdirSync(subDir).sort()) {
      const match = /^agent-(.+)\.jsonl$/.exec(name);
      if (!match) continue;
      const meta = readMeta(join(subDir, `agent-${match[1]}.meta.json`));
      const facts = readParticipant(join(subDir, name), { agent: match[1], skipSidechain: false });
      agents.push({
        ...facts,
        role: meta.agentType || 'unknown',
        model: meta.model || facts.model,
        description: typeof meta.description === 'string' ? meta.description : '',
        followUps: main.sentTo.filter((to) => to === match[1]).length,
      });
    }
  }
  agents.sort((a, b) => (a.startedAt ?? '').localeCompare(b.startedAt ?? '') || a.agent.localeCompare(b.agent));
  agents.forEach((agent, index) => {
    agent.order = index + 1;
  });

  const readers = new Map();
  for (const participant of [main, ...agents]) {
    for (const path of participant.reads) {
      const entry = readers.get(path) ?? { path, readers: new Set(), reads: 0 };
      entry.readers.add(participant.agent);
      entry.reads += 1;
      readers.set(path, entry);
    }
  }
  const duplicateReads = [...readers.values()]
    .filter((entry) => entry.readers.size > 1)
    .map((entry) => ({ path: entry.path, readers: [...entry.readers].sort(), reads: entry.reads }))
    .sort((a, b) => b.readers.length - a.readers.length || b.reads - a.reads || a.path.localeCompare(b.path));

  const times = [main, ...agents].flatMap((p) => [p.startedAt, p.endedAt]).filter(Boolean).sort();
  const startedAt = times[0] ?? null;
  const endedAt = times.at(-1) ?? null;

  const strip = ({ sentTo, reads, ...rest }) => ({ ...rest, filesRead: new Set(reads).size });
  return {
    session: {
      id: sessionId,
      projectDir,
      startedAt,
      endedAt,
      durationMs: startedAt && endedAt ? Date.parse(endedAt) - Date.parse(startedAt) : 0,
    },
    usage: sessionUsage(projectDir, sessionId),
    main: strip(main),
    agents: agents.map(strip),
    duplicateReads,
  };
}

export function formatDuration(ms) {
  const seconds = Math.round(ms / 1000);
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m ${s}s`;
  return `${s}s`;
}

const num = (value) => value.toLocaleString('en-US');
const cell = (value) => String(value).replaceAll('|', '\\|').replaceAll('\n', ' ');
const clock = (iso) => (iso ? iso.slice(11, 19) : '-');
const calls = (toolCalls) =>
  Object.entries(toolCalls)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name, count]) => `${name} ${count}`)
    .join(', ') || '-';
const errors = (e) => `${e.hook}/${e.permission}/${e.command}/${e.other}`;

const DUPLICATE_ROWS = 25;

export function formatReport(report) {
  const { session, main, agents } = report;
  const roles = {};
  for (const agent of agents) roles[agent.role] = (roles[agent.role] ?? 0) + 1;
  const roleList = Object.entries(roles).map(([role, count]) => `${role} ${count}`).join(', ') || 'none';

  const row = (order, p, role, description, followUps) =>
    `| ${order} | ${clock(p.startedAt)} | ${cell(role)} | ${p.agent} | ${cell(p.model ?? '-')} | ${cell(description)} | ${formatDuration(p.durationMs)} | ${p.messages} | ${cell(calls(p.toolCalls))} | ${errors(p.toolErrors)} | ${followUps} | ${p.filesRead} | ${num(p.tokens.inputEquivalent)} | ${num(p.tokens.output)} |`;

  const lines = [
    `Session: ${session.id}`,
    `Project folder: ${session.projectDir}`,
    `Span (UTC): ${session.startedAt ?? '-'} to ${session.endedAt ?? '-'} (${formatDuration(session.durationMs)})`,
    `Subagents: ${agents.length} (${roleList})`,
    '',
    '## Token usage by role',
    '',
    formatTable(report.usage).trimEnd(),
    '',
    '## Timeline',
    '',
    'Errors are hook/permission/command/other. Follow-ups are SendMessage calls from the main session to that agent.',
    '',
    '| # | Start (UTC) | Role | Agent | Model | Description | Duration | Messages | Tool calls | Errors | Follow-ups | Files read | Input-equivalent | Output |',
    '| ---: | --- | --- | --- | --- | --- | --- | ---: | --- | --- | ---: | ---: | ---: | ---: |',
    row(0, main, 'main', '', '-'),
    ...agents.map((agent) => row(agent.order, agent, agent.role, agent.description, agent.followUps)),
    '',
    '## Files read by several agents',
    '',
  ];
  const label = new Map([['main', 'main'], ...agents.map((agent) => [agent.agent, `#${agent.order} ${agent.role}`])]);
  const shown = report.duplicateReads.slice(0, DUPLICATE_ROWS);
  if (shown.length === 0) lines.push('None.');
  else {
    lines.push('Readers are timeline numbers and roles. Reads count Read calls and shell reads (cat, head, tail, sed, wc, nl, less, more).', '');
    lines.push('| File | Readers | Reads |', '| --- | --- | ---: |');
    for (const entry of shown) {
      lines.push(`| ${cell(entry.path)} | ${entry.readers.map((reader) => label.get(reader) ?? reader).join(', ')} | ${entry.reads} |`);
    }
    const rest = report.duplicateReads.length - shown.length;
    if (rest > 0) lines.push('', `${rest} more files; see --json.`);
  }
  return `${lines.join('\n')}\n`;
}

function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    process.stderr.write(`workflow-retro: ${error.message}\n\n${USAGE}\n`);
    return 2;
  }
  if (options.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  try {
    const { session, projectDir } = resolveSession(options, 'workflow-retro');
    const report = analyzeSession(projectDir, session);
    process.stdout.write(options.json ? `${JSON.stringify(report, null, 2)}\n` : formatReport(report));
    return 0;
  } catch (error) {
    process.stderr.write(`workflow-retro: ${error.message}\n`);
    return 2;
  }
}

const invoked = process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href;
if (invoked === import.meta.url) process.exitCode = main(process.argv.slice(2));
