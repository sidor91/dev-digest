import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { sessionUsage } from './sdd-usage.mjs';
import { analyzeSession, classifyError, formatReport, parseArgs, shellReads } from './workflow-retro.mjs';

const script = fileURLToPath(new URL('workflow-retro.mjs', import.meta.url));

function env(extra = {}) {
  const copy = { ...process.env, ...extra };
  if (!('CLAUDE_CODE_SESSION_ID' in extra)) delete copy.CLAUDE_CODE_SESSION_ID;
  return copy;
}

// Synthetic transcript lines in the shape Claude Code 2.1.333 writes.
const usage = (input, output, w5m, w1h, read) => ({
  input_tokens: input,
  output_tokens: output,
  cache_creation_input_tokens: w5m + w1h,
  cache_read_input_tokens: read,
  cache_creation: { ephemeral_5m_input_tokens: w5m, ephemeral_1h_input_tokens: w1h },
});
const toolUse = (id, name, input) => ({ type: 'tool_use', id, name, input });
const assistant = (timestamp, id, content, u = usage(1, 1, 0, 0, 0)) => ({
  type: 'assistant',
  timestamp,
  cwd: '/repo',
  message: { id, model: 'claude-opus-5-5', usage: u, content },
});
const result = (timestamp, toolUseId, content, isError = false) => ({
  type: 'user',
  timestamp,
  cwd: '/repo',
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content, is_error: isError }] },
});
const jsonl = (lines) => lines.map((line) => JSON.stringify(line)).join('\n') + '\n';

const SECRET = 'SECRET-PROMPT-TEXT';

function project(context) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'devdigest-workflow-retro-')));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeSession(dir, id = 's1') {
  writeFileSync(
    join(dir, `${id}.jsonl`),
    jsonl([
      { type: 'user', timestamp: '2026-12-06T10:00:00.000Z', message: { role: 'user', content: SECRET } },
      assistant('2026-12-06T10:00:01.000Z', 'm1', [
        toolUse('t-read-main', 'Read', { file_path: '/repo/AGENTS.md' }),
      ], usage(10, 20, 0, 100, 1000)),
      assistant('2026-12-06T10:00:02.000Z', 'm2', [
        toolUse('t-agent-plan', 'Agent', { subagent_type: 'implementation-planner', description: 'Plan', prompt: SECRET }),
      ]),
      // A request copy repeats the tool_use; it must not count again.
      { type: 'api-request-blob', message: { content: [toolUse('t-agent-plan', 'Agent', { prompt: SECRET })] } },
      assistant('2026-12-06T10:05:00.000Z', 'm3', [
        toolUse('t-agent-impl', 'Agent', { subagent_type: 'implementer', description: 'Implement T1', prompt: SECRET }),
      ]),
      assistant('2026-12-06T10:20:00.000Z', 'm4', [
        toolUse('t-send-1', 'SendMessage', { to: 'bbb', message: SECRET }),
      ]),
      assistant('2026-12-06T10:25:00.000Z', 'm5', [
        toolUse('t-send-2', 'SendMessage', { to: 'bbb', message: SECRET }),
      ]),
      result('2026-12-06T10:25:01.000Z', 't-send-2', 'Session local_x not found.', true),
      assistant('2026-12-06T10:30:00.000Z', 'm6', [{ type: 'text', text: 'done' }]),
    ]),
  );
  const sub = join(dir, id, 'subagents');
  mkdirSync(sub, { recursive: true });
  const agent = (name, meta, lines) => {
    if (meta) writeFileSync(join(sub, `agent-${name}.meta.json`), JSON.stringify(meta));
    writeFileSync(join(sub, `agent-${name}.jsonl`), jsonl(lines.map((line) => ({ ...line, isSidechain: true, agentId: name }))));
  };
  // Written second on disk but launched first: the timeline sorts by start time.
  agent('bbb', { agentType: 'implementer', model: 'claude-sonnet-5-5', description: 'Implement T1', toolUseId: 't-agent-impl' }, [
    { type: 'user', timestamp: '2026-12-06T10:05:01.000Z', message: { role: 'user', content: SECRET } },
    assistant('2026-12-06T10:05:02.000Z', 'b1', [
      toolUse('b-read-1', 'Read', { file_path: '/repo/AGENTS.md' }),
      toolUse('b-read-2', 'Read', { file_path: '/repo/server/src/a.ts' }),
    ], usage(5, 50, 300, 0, 2000)),
    // The same message again, once per content block: count tokens once.
    assistant('2026-12-06T10:05:02.000Z', 'b1', [toolUse('b-read-2', 'Read', { file_path: '/repo/server/src/a.ts' })], usage(5, 50, 300, 0, 2000)),
    result('2026-12-06T10:05:03.000Z', 'b-read-1', 'ok'),
    assistant('2026-12-06T10:06:00.000Z', 'b2', [toolUse('b-write', 'Write', { file_path: '/repo/x.ts', content: SECRET })]),
    result('2026-12-06T10:06:01.000Z', 'b-write', 'PreToolUse:Write hook error: [guard]: blocked', true),
    assistant('2026-12-06T10:07:00.000Z', 'b3', [toolUse('b-bash', 'Bash', { command: 'cat docs/x.md && pnpm test' })]),
    result('2026-12-06T10:07:30.000Z', 'b-bash', 'Exit code 1\nFAIL', true),
    assistant('2026-12-06T10:08:00.000Z', 'b4', [toolUse('b-bash-2', 'Bash', { command: 'rm -rf x' })]),
    result('2026-12-06T10:08:01.000Z', 'b-bash-2', 'Permission for this action was denied by the Claude Code auto mode classifier.', true),
    assistant('2026-12-06T10:15:00.000Z', 'b5', [{ type: 'text', text: 'report' }]),
  ]);
  agent('aaa', { agentType: 'implementation-planner', model: 'claude-opus-5-5', description: 'Plan', toolUseId: 't-agent-plan' }, [
    { type: 'user', timestamp: '2026-12-06T10:00:03.000Z', message: { role: 'user', content: SECRET } },
    assistant('2026-12-06T10:00:04.000Z', 'a1', [
      toolUse('a-read-1', 'Read', { file_path: '/repo/server/src/a.ts' }),
      toolUse('a-read-2', 'Read', { file_path: '/repo/server/src/a.ts' }),
    ], usage(3, 30, 0, 400, 500)),
    assistant('2026-12-06T10:03:00.000Z', 'a3', [toolUse('a-bash', 'Bash', { command: "sed -n '1,20p' /repo/docs/x.md" })]),
    assistant('2026-12-06T10:04:00.000Z', 'a2', [{ type: 'text', text: 'plan' }]),
  ]);
  agent('ccc', null, [assistant('2026-12-06T10:40:00.000Z', 'c1', [{ type: 'text', text: 'x' }])]);
  return id;
}

describe('parseArgs', () => {
  test('reads --session, --project-dir and --json', () => {
    assert.deepEqual(parseArgs(['--session', 'abc-1', '--project-dir', '/p', '--json']), {
      session: 'abc-1',
      projectDir: '/p',
      json: true,
      help: false,
    });
  });

  test('rejects unknown options, missing values and unsafe session ids', () => {
    assert.throws(() => parseArgs(['--nope']), /unknown option/);
    assert.throws(() => parseArgs(['--session']), /needs a value/);
    assert.throws(() => parseArgs(['--session', '../x']), /letters, digits/);
  });
});

describe('classifyError', () => {
  test('sorts tool errors into hook, permission, command and other', () => {
    assert.equal(classifyError('PreToolUse:Write hook error: [x]: no'), 'hook');
    assert.equal(classifyError('Permission for this action was denied by the Claude Code auto mode classifier.'), 'permission');
    assert.equal(classifyError("The user doesn't want to proceed with this tool use."), 'permission');
    assert.equal(classifyError('Exit code 1\nboom'), 'command');
    assert.equal(classifyError([{ type: 'text', text: 'Exit code 2' }]), 'command');
    assert.equal(classifyError('socket hang up'), 'other');
  });
});

describe('shellReads', () => {
  test('finds files that cat, head, tail, sed, wc and nl read, after a cd', () => {
    assert.deepEqual(shellReads("cd /repo && cat AGENTS.md; sed -n '1,40p' server/a.ts | head -5", '/x'), [
      '/repo/AGENTS.md',
      '/repo/server/a.ts',
    ]);
    assert.deepEqual(shellReads('head -40 /repo/README.md && wc -l scripts/b.mjs', '/repo'), [
      '/repo/README.md',
      '/repo/scripts/b.mjs',
    ]);
  });

  test('skips options, globs, redirects and other commands', () => {
    assert.deepEqual(shellReads('cat .scratch/*/plan.md; ls docs; grep -n x a.ts; cat > out.md', '/repo'), []);
  });
});

describe('analyzeSession', () => {
  test('lists agents in launch order with role, model, description and duration', (context) => {
    const dir = project(context);
    const report = analyzeSession(dir, writeSession(dir));
    assert.deepEqual(
      report.agents.map((a) => [a.order, a.agent, a.role, a.model, a.description]),
      [
        [1, 'aaa', 'implementation-planner', 'claude-opus-5-5', 'Plan'],
        [2, 'bbb', 'implementer', 'claude-sonnet-5-5', 'Implement T1'],
        [3, 'ccc', 'unknown', 'claude-opus-5-5', ''],
      ],
    );
    assert.equal(report.agents[0].startedAt, '2026-12-06T10:00:03.000Z');
    assert.equal(report.agents[1].durationMs, 10 * 60 * 1000 - 1000);
    assert.equal(report.session.durationMs, 40 * 60 * 1000);
  });

  test('counts each tool call once and ignores request copies', (context) => {
    const dir = project(context);
    const report = analyzeSession(dir, writeSession(dir));
    const bbb = report.agents.find((a) => a.agent === 'bbb');
    assert.deepEqual(bbb.toolCalls, { Bash: 2, Read: 2, Write: 1 });
    assert.deepEqual(report.main.toolCalls, { Agent: 2, Read: 1, SendMessage: 2 });
  });

  test('classifies tool errors per agent and for the main session', (context) => {
    const dir = project(context);
    const report = analyzeSession(dir, writeSession(dir));
    const bbb = report.agents.find((a) => a.agent === 'bbb');
    assert.deepEqual(bbb.toolErrors, { hook: 1, permission: 1, command: 1, other: 0 });
    assert.deepEqual(report.main.toolErrors, { hook: 0, permission: 0, command: 0, other: 1 });
  });

  test('counts follow-up messages the main session sent to each agent', (context) => {
    const dir = project(context);
    const report = analyzeSession(dir, writeSession(dir));
    assert.deepEqual(
      report.agents.map((a) => [a.agent, a.followUps]),
      [['aaa', 0], ['bbb', 2], ['ccc', 0]],
    );
  });

  test('sums tokens per agent once per message.id and matches sdd-usage totals', (context) => {
    const dir = project(context);
    const id = writeSession(dir);
    const report = analyzeSession(dir, id);
    const bbb = report.agents.find((a) => a.agent === 'bbb');
    assert.equal(bbb.tokens.output, 50 + 1 * 4);
    assert.equal(bbb.tokens.write5m, 300);
    const all = [report.main, ...report.agents].reduce((sum, a) => sum + a.tokens.output, 0);
    const expected = sessionUsage(dir, id).reduce((sum, row) => sum + row.output, 0);
    assert.equal(all, expected);
    assert.equal(report.usage.length, sessionUsage(dir, id).length);
  });

  test('reports files read by two or more agents with Read or a shell command, relative to the cwd', (context) => {
    const dir = project(context);
    const report = analyzeSession(dir, writeSession(dir));
    assert.deepEqual(report.duplicateReads, [
      { path: 'server/src/a.ts', readers: ['aaa', 'bbb'], reads: 3 },
      { path: 'AGENTS.md', readers: ['bbb', 'main'], reads: 2 },
      { path: 'docs/x.md', readers: ['aaa', 'bbb'], reads: 2 },
    ]);
  });

  test('throws when the session transcript is missing', (context) => {
    const dir = project(context);
    assert.throws(() => analyzeSession(dir, 'nope'), /no transcript/);
  });
});

describe('formatReport', () => {
  test('prints usage, timeline and duplicate reads without prompt text', (context) => {
    const dir = project(context);
    const text = formatReport(analyzeSession(dir, writeSession(dir)));
    assert.match(text, /## Token usage by role/);
    assert.match(text, /## Timeline/);
    assert.match(text, /\| 2 \| 10:05:01 \| implementer \| bbb \| claude-sonnet-5-5 \| Implement T1 \| 9m 59s \|/);
    assert.match(text, /## Files read by several agents/);
    assert.match(text, /\| server\/src\/a\.ts \| #1 implementation-planner, #2 implementer \| 3 \|/);
    assert.match(text, /\| AGENTS\.md \| #2 implementer, main \| 2 \|/);
    assert.doesNotMatch(text, new RegExp(SECRET));
  });
});

describe('CLI', () => {
  test('prints JSON for --json without prompt text', (context) => {
    const dir = project(context);
    const id = writeSession(dir);
    const run = spawnSync(process.execPath, [script, '--project-dir', dir, '--session', id, '--json'], { encoding: 'utf8', env: env() });
    assert.equal(run.status, 0, run.stderr);
    const data = JSON.parse(run.stdout);
    assert.equal(data.session.id, id);
    assert.equal(data.agents.length, 3);
    assert.doesNotMatch(run.stdout, new RegExp(SECRET));
  });

  test('exits with 2 and a reason for a missing session', (context) => {
    const dir = project(context);
    const run = spawnSync(process.execPath, [script, '--project-dir', dir, '--session', 'missing'], { encoding: 'utf8', env: env() });
    assert.equal(run.status, 2);
    assert.match(run.stderr, /workflow-retro: no transcript/);
  });
});
