import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { hookScripts, parseArgs, runChecks, startFolder } from './sdd-preflight.mjs';
import { projectKey } from './sdd-usage.mjs';

const script = fileURLToPath(new URL('sdd-preflight.mjs', import.meta.url));
const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'sdd-preflight-')));
after(() => rmSync(base, { recursive: true, force: true }));

const AGENT = `---
name: planner
hooks:
  PreToolUse:
    - matcher: Write
      hooks:
        - type: command
          command: '"$CLAUDE_PROJECT_DIR"/.claude/hooks/write-guard.mjs || exit 2'
---
body
`;

// A git checkout with one role whose hook runs .claude/hooks/write-guard.mjs.
function checkout(name, { hook = true } = {}) {
  const root = join(base, name);
  mkdirSync(join(root, '.claude', 'agents'), { recursive: true });
  writeFileSync(join(root, '.claude', 'agents', 'planner.md'), AGENT);
  if (hook) {
    mkdirSync(join(root, '.claude', 'hooks'), { recursive: true });
    writeFileSync(join(root, '.claude', 'hooks', 'write-guard.mjs'), '');
  }
  assert.equal(spawnSync('git', ['init', '-q', root]).status, 0);
  return root;
}

function transcript(name, ...cwds) {
  const file = join(base, `${name}.jsonl`);
  const lines = [{ type: 'summary' }, ...cwds.map((cwd) => ({ type: 'user', cwd }))];
  writeFileSync(file, lines.map((line) => JSON.stringify(line)).join('\n') + '\n');
  return file;
}

const failed = (checks) => checks.filter((check) => !check.ok).map((check) => check.name);

describe('startFolder', () => {
  test('returns the first recorded cwd, not a later one', () => {
    assert.equal(startFolder(transcript('order', '/a/start', '/b/later')), '/a/start');
  });

  test('returns null when no line records a cwd', () => {
    assert.equal(startFolder(transcript('none')), null);
  });
});

describe('hookScripts', () => {
  test('lists the scripts that roles run through $CLAUDE_PROJECT_DIR', () => {
    assert.deepEqual(hookScripts(checkout('list')), ['.claude/hooks/write-guard.mjs']);
  });
});

describe('runChecks', () => {
  test('passes when the session started in the checkout it works in', () => {
    const root = checkout('same');
    const checks = runChecks({ transcript: transcript('same', root, join(root, 'server')), cwd: join(root, '.claude') });
    assert.deepEqual(failed(checks), []);
    assert.deepEqual(checks.map((check) => check.name), ['start', 'hooks']);
  });

  test('fails start and hooks when the session started in another checkout without the hook', () => {
    const work = checkout('work');
    const other = checkout('other', { hook: false });
    const checks = runChecks({ transcript: transcript('moved', other, work), cwd: work });
    assert.deepEqual(failed(checks), ['start', 'hooks']);
    assert.match(checks[0].detail, /Open a new session in /);
  });

  test('fails start when the start folder no longer exists', () => {
    const work = checkout('gone-work');
    const checks = runChecks({ transcript: transcript('gone', join(base, 'deleted-worktree'), work), cwd: work });
    assert.deepEqual(failed(checks), ['start', 'hooks']);
  });

  test('fails a package without node_modules and passes one with it', () => {
    const root = checkout('pkgs');
    mkdirSync(join(root, 'client', 'node_modules'), { recursive: true });
    mkdirSync(join(root, 'server'), { recursive: true });
    const checks = runChecks({ transcript: transcript('pkgs', root), cwd: root, packages: ['client', 'server'] });
    assert.deepEqual(
      checks.filter((check) => check.name === 'packages').map((check) => check.ok),
      [true, false],
    );
  });

  test('checks tools on PATH', () => {
    const root = checkout('tools');
    const checks = runChecks({ transcript: transcript('tools', root), cwd: root, tools: ['git', 'no-such-tool-sdd-preflight'] });
    assert.deepEqual(
      checks.filter((check) => check.name === 'tools').map((check) => check.ok),
      [true, false],
    );
  });
});

describe('parseArgs', () => {
  test('splits lists and rejects unsafe names', () => {
    assert.deepEqual(parseArgs(['--packages', 'client, server', '--tools', 'agent-browser']).packages, ['client', 'server']);
    assert.throws(() => parseArgs(['--tools', 'rm;ls']), /--tools item/);
    assert.throws(() => parseArgs(['--packages']), /needs a value/);
  });
});

describe('CLI', () => {
  function run(args, cwd, session) {
    const env = { ...process.env, CLAUDE_CONFIG_DIR: join(base, 'config') };
    delete env.CLAUDE_CODE_SESSION_ID;
    return spawnSync(process.execPath, [script, ...args, ...(session ? ['--session', session] : [])], { cwd, env, encoding: 'utf8' });
  }

  function session(id, root, start) {
    const dir = join(base, 'config', 'projects', projectKey(start));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${id}.jsonl`), JSON.stringify({ type: 'user', cwd: start }) + '\n');
  }

  test('exits 0 when every check passes', () => {
    const root = checkout('cli-ok');
    session('s-ok', root, root);
    const result = run([], root, 's-ok');
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^PASS start:/m);
  });

  test('exits 1 when the session started elsewhere', () => {
    const work = checkout('cli-work');
    const other = checkout('cli-other', { hook: false });
    session('s-bad', work, other);
    const result = run([], work, 's-bad');
    assert.equal(result.status, 1);
    assert.match(result.stdout, /^FAIL start:/m);
  });

  test('exits 2 without a session', () => {
    const result = run([], checkout('cli-none'));
    assert.equal(result.status, 2);
    assert.match(result.stderr, /no session/);
  });
});
