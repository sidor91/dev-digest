import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { findSessionProject, formatTable, latestSession, parseArgs, projectKey, sessionUsage } from './sdd-usage.mjs';

const script = fileURLToPath(new URL('sdd-usage.mjs', import.meta.url));

// The child's environment without the caller's session, so tests stay hermetic.
function env(extra = {}) {
  const copy = { ...process.env, ...extra };
  if (!('CLAUDE_CODE_SESSION_ID' in extra)) delete copy.CLAUDE_CODE_SESSION_ID;
  return copy;
}

// Synthetic transcript lines in the shape Claude Code 2.1.333 writes.
function assistant(id, model, usage, extra = {}) {
  return { type: 'assistant', isSidechain: false, message: { id, model, usage }, ...extra };
}
const usage = (input, output, w5m, w1h, read) => ({
  input_tokens: input,
  output_tokens: output,
  cache_creation_input_tokens: w5m + w1h,
  cache_read_input_tokens: read,
  cache_creation: { ephemeral_5m_input_tokens: w5m, ephemeral_1h_input_tokens: w1h },
});
const jsonl = (lines) => lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n') + '\n';

function project(context) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'devdigest-sdd-usage-')));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeSession(dir, id) {
  writeFileSync(
    join(dir, `${id}.jsonl`),
    jsonl([
      { type: 'user', message: { role: 'user', content: 'hi' } },
      // The same message is written once per content block; count it once.
      assistant('msg_main_1', 'claude-opus-5-5', usage(2, 100, 0, 1000, 5000)),
      assistant('msg_main_1', 'claude-opus-5-5', usage(2, 100, 0, 1000, 5000)),
      assistant('msg_main_2', 'claude-opus-5-5', usage(1, 50, 0, 200, 6000)),
      // A sidechain copy in the main file belongs to a subagent; skip it here.
      assistant('msg_side_x', 'claude-sonnet-5-5', usage(9, 9, 9, 9, 9), { isSidechain: true }),
      'not json',
      { type: 'system', subtype: 'info' },
    ]),
  );
  const sub = join(dir, id, 'subagents');
  mkdirSync(sub, { recursive: true });
  const agent = (name, meta, lines) => {
    writeFileSync(join(sub, `agent-${name}.meta.json`), JSON.stringify(meta));
    writeFileSync(join(sub, `agent-${name}.jsonl`), jsonl(lines.map((line) => ({ ...line, isSidechain: true }))));
  };
  agent('a1', { agentType: 'implementer', model: 'claude-sonnet-5-5' }, [
    assistant('msg_impl_1', 'claude-sonnet-5-5', usage(3, 300, 2000, 0, 10000)),
    assistant('msg_impl_1', 'claude-sonnet-5-5', usage(3, 300, 2000, 0, 10000)),
  ]);
  agent('a2', { agentType: 'implementer', model: 'opus' }, [assistant('msg_impl_2', 'claude-opus-5-5', usage(4, 400, 3000, 0, 20000))]);
  agent('a3', { agentType: 'spec-creator', model: 'claude-opus-5-5' }, [
    // No cache_creation breakdown: the whole write counts as 5m.
    assistant('msg_spec_1', 'claude-opus-5-5', {
      input_tokens: 5,
      output_tokens: 500,
      cache_creation_input_tokens: 700,
      cache_read_input_tokens: 800,
    }),
    assistant('msg_spec_2', 'claude-opus-5-5', usage(1, 10, 0, 4000, 900)),
  ]);
  // An agent transcript without a meta file.
  writeFileSync(join(sub, 'agent-a4.jsonl'), jsonl([assistant('msg_x_1', 'claude-sonnet-5-5', usage(1, 1, 1, 0, 1))]));
}

const byRole = (rows) => Object.fromEntries(rows.map((row) => [row.role, row]));

describe('projectKey', () => {
  test('replaces every "/" and "." of the cwd with "-"', () => {
    assert.equal(
      projectKey('/Users/u/Git/dev-digest/.claude/worktrees/feature-x'),
      '-Users-u-Git-dev-digest--claude-worktrees-feature-x',
    );
  });

  test('replaces every other non-alphanumeric character with "-"', () => {
    assert.equal(projectKey('/Users/u/My Projects/dev_digest@2'), '-Users-u-My-Projects-dev-digest-2');
  });
});

describe('parseArgs', () => {
  test('the help text names the CLAUDE_CODE_SESSION_ID default', () => {
    const result = spawnSync(process.execPath, [script, '--help'], { encoding: 'utf8', env: env() });
    assert.equal(result.status, 0);
    assert.match(result.stdout, /--session <id>.*default: CLAUDE_CODE_SESSION_ID/);
  });

  test('reads --session and --project-dir', () => {
    assert.deepEqual(parseArgs(['--session', 'abc', '--project-dir', '/p']), { session: 'abc', projectDir: '/p', help: false });
    assert.deepEqual(parseArgs([]), { session: undefined, projectDir: undefined, help: false });
  });

  test('rejects unknown options and missing values', () => {
    assert.throws(() => parseArgs(['--json']), /unknown option "--json"/);
    assert.throws(() => parseArgs(['--session']), /--session needs a value/);
  });

  test('accepts a session ID of letters, digits, and hyphens only', () => {
    assert.equal(parseArgs(['--session', 'eb7740fe-d134-439e-833b-81ad30f79e7d']).session, 'eb7740fe-d134-439e-833b-81ad30f79e7d');
    for (const bad of ['../x', 'a/b', 'a.jsonl', 'a b', '*']) {
      assert.throws(() => parseArgs(['--session', bad]), /--session must contain only letters, digits, and "-"/, bad);
    }
  });
});

describe('sessionUsage', () => {
  test('sums main-session usage once per message.id and skips sidechain copies', (context) => {
    const dir = project(context);
    writeSession(dir, 's1');
    const main = byRole(sessionUsage(dir, 's1')).main;
    assert.deepEqual(
      { agents: main.agents, messages: main.messages, input: main.input, output: main.output, write5m: main.write5m, write1h: main.write1h, read: main.read },
      { agents: 1, messages: 2, input: 3, output: 150, write5m: 0, write1h: 1200, read: 11000 },
    );
    assert.deepEqual(main.models, ['claude-opus-5-5']);
  });

  test('groups subagents by role from .meta.json and lists the models that ran', (context) => {
    const dir = project(context);
    writeSession(dir, 's1');
    const impl = byRole(sessionUsage(dir, 's1')).implementer;
    assert.deepEqual(
      { agents: impl.agents, messages: impl.messages, input: impl.input, output: impl.output, write5m: impl.write5m, read: impl.read },
      { agents: 2, messages: 2, input: 7, output: 700, write5m: 5000, read: 30000 },
    );
    assert.deepEqual(impl.models, ['claude-opus-5-5', 'claude-sonnet-5-5']);
  });

  test('splits cache writes into 5m and 1h, and keeps a write without a breakdown as unsplit', (context) => {
    const dir = project(context);
    writeSession(dir, 's1');
    const spec = byRole(sessionUsage(dir, 's1'))['spec-creator'];
    assert.equal(spec.write5m, 0);
    assert.equal(spec.writeUnsplit, 700);
    assert.equal(spec.write1h, 4000);
    assert.equal(spec.read, 1700);
  });

  test('puts an agent without a meta file under "unknown" and lists main first', (context) => {
    const dir = project(context);
    writeSession(dir, 's1');
    const rows = sessionUsage(dir, 's1');
    assert.equal(rows[0].role, 'main');
    assert.equal(byRole(rows).unknown.agents, 1);
  });

  test('throws when the session transcript is missing', (context) => {
    const dir = project(context);
    assert.throws(() => sessionUsage(dir, 'nope'), /no transcript .*nope\.jsonl/);
  });
});

describe('latestSession', () => {
  test('returns the most recently modified session id', (context) => {
    const dir = project(context);
    writeFileSync(join(dir, 'old.jsonl'), '\n');
    writeFileSync(join(dir, 'new.jsonl'), '\n');
    utimesSync(join(dir, 'old.jsonl'), new Date(1000), new Date(1000));
    utimesSync(join(dir, 'new.jsonl'), new Date(2000), new Date(2000));
    assert.equal(latestSession(dir), 'new');
  });

  test('returns null for a folder without sessions', (context) => {
    assert.equal(latestSession(project(context)), null);
  });
});

describe('findSessionProject', () => {
  test('finds the project folder that holds <id>.jsonl', (context) => {
    const projects = project(context);
    mkdirSync(join(projects, '-a'), { recursive: true });
    mkdirSync(join(projects, '-b'), { recursive: true });
    writeFileSync(join(projects, '-b', 's9.jsonl'), '\n');
    assert.equal(findSessionProject(projects, 's9'), join(projects, '-b'));
  });

  test('returns null when no project holds the session or the folder is missing', (context) => {
    const projects = project(context);
    assert.equal(findSessionProject(projects, 's9'), null);
    assert.equal(findSessionProject(join(projects, 'missing'), 's9'), null);
  });
});

describe('formatTable', () => {
  test('prints one Markdown row per role and a total row', () => {
    const rows = [
      { role: 'main', agents: 1, messages: 2, models: ['claude-opus-5-5'], input: 3, output: 150, write5m: 0, write1h: 1200, writeUnsplit: 0, read: 11000 },
      { role: 'implementer', agents: 2, messages: 2, models: ['claude-sonnet-5-5'], input: 7, output: 700, write5m: 5000, write1h: 0, writeUnsplit: 0, read: 30000 },
    ];
    const lines = formatTable(rows).trim().split('\n');
    assert.equal(lines[0], '| Role | Agents | Models | Input | Output | Cache write 5m | Cache write 1h | Cache write (unsplit) | Cache read | Total | Input-equivalent |');
    // Input-equivalent: input + 1.25 x write 5m + 2 x write 1h + 1.25 x unsplit write + 0.1 x read; output is not weighted.
    assert.equal(lines[2], '| main | 1 | claude-opus-5-5 | 3 | 150 | 0 | 1,200 | 0 | 11,000 | 12,353 | 3,503 |');
    assert.equal(lines[3], '| implementer | 2 | claude-sonnet-5-5 | 7 | 700 | 5,000 | 0 | 0 | 30,000 | 35,707 | 9,257 |');
    assert.equal(lines.at(-1), '| **Total** | 3 |  | 10 | 850 | 5,000 | 1,200 | 0 | 41,000 | 48,060 | 12,760 |');
    assert.ok(!formatTable(rows).includes('Note:'), 'no note without unsplit writes');
  });

  test('weighs unsplit cache writes as 5m and adds a note', () => {
    const rows = [
      { role: 'spec-creator', agents: 1, messages: 1, models: [], input: 5, output: 500, write5m: 0, write1h: 0, writeUnsplit: 700, read: 800 },
    ];
    const text = formatTable(rows);
    // 5 + 1.25 x 700 + 0.1 x 800 = 960
    assert.match(text, /\| spec-creator \| 1 \|  \| 5 \| 500 \| 0 \| 0 \| 700 \| 800 \| 2,005 \| 960 \|/);
    assert.match(text, /Note: 700 cache-write tokens had no 5m\/1h split/);
  });
});

describe('command line', () => {
  test('prints the table for --project-dir and --session', (context) => {
    const dir = project(context);
    writeSession(dir, 's1');
    const result = spawnSync(process.execPath, [script, '--project-dir', dir, '--session', 's1'], { encoding: 'utf8', env: env() });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /\| implementer \| 2 \|/);
    assert.match(result.stdout, /\| \*\*Total\*\* \|/);
  });

  test('without a session, uses the latest in --project-dir and warns', (context) => {
    const dir = project(context);
    writeSession(dir, 's1');
    const result = spawnSync(process.execPath, [script, '--project-dir', dir], { encoding: 'utf8', env: env() });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Session: s1/);
    assert.match(result.stderr, /warning: no session given/);
  });

  test('defaults to CLAUDE_CODE_SESSION_ID and finds its project folder', (context) => {
    const config = project(context);
    const dir = join(config, 'projects', '-somewhere-else');
    mkdirSync(dir, { recursive: true });
    writeSession(dir, 'sess-1');
    const result = spawnSync(process.execPath, [script], {
      encoding: 'utf8',
      env: env({ CLAUDE_CONFIG_DIR: config, CLAUDE_CODE_SESSION_ID: 'sess-1' }),
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Session: sess-1/);
    assert.match(result.stdout, new RegExp(`Project folder: ${dir}`));
    assert.equal(result.stderr, '');
  });

  test('falls back to the latest session of the cwd project with a warning', (context) => {
    const config = project(context);
    const cwd = project(context);
    const dir = join(config, 'projects', projectKey(cwd));
    mkdirSync(dir, { recursive: true });
    writeSession(dir, 'latest-1');
    const result = spawnSync(process.execPath, [script], { cwd, encoding: 'utf8', env: env({ CLAUDE_CONFIG_DIR: config }) });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Session: latest-1/);
    assert.match(result.stderr, /warning: no session given and CLAUDE_CODE_SESSION_ID is not set/);
  });

  test('exits with 2 when CLAUDE_CODE_SESSION_ID is not in any project', (context) => {
    const config = project(context);
    mkdirSync(join(config, 'projects', '-x'), { recursive: true });
    const result = spawnSync(process.execPath, [script], {
      encoding: 'utf8',
      env: env({ CLAUDE_CONFIG_DIR: config, CLAUDE_CODE_SESSION_ID: 'gone-1' }),
    });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /no project folder .* holds gone-1\.jsonl/);
  });

  test('exits with 2 for an invalid CLAUDE_CODE_SESSION_ID', () => {
    const result = spawnSync(process.execPath, [script], { encoding: 'utf8', env: env({ CLAUDE_CODE_SESSION_ID: '../x' }) });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /CLAUDE_CODE_SESSION_ID must contain only letters, digits, and "-"/);
  });

  test('exits with 2 and a reason for a missing session', (context) => {
    const dir = project(context);
    const result = spawnSync(process.execPath, [script, '--project-dir', dir, '--session', 'nope'], { encoding: 'utf8', env: env() });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /no transcript/);
  });
});
