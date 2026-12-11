import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

// A hook that hangs fails its own test instead of stalling the whole run.
const HOOK_TIMEOUT_MS = 10_000;

const realScript = fileURLToPath(new URL('planner-write-guard.mjs', import.meta.url));
const realCommon = fileURLToPath(new URL('guard-common.mjs', import.meta.url));
const agentFile = fileURLToPath(new URL('../agents/implementation-planner.md', import.meta.url));

// Stable fragments of the stderr reasons.
const OUTSIDE = 'may write only';
const DOTDOT = '".." segments';
const ABSOLUTE = 'requires an absolute file path';
const BAD_INPUT = 'could not check this write';

function mkRoot(context, prefix) {
  // realpath: macOS resolves /var to /private/var, and the guard canonicalizes paths.
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function put(root, path, content = '') {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function installScript(root) {
  mkdirSync(join(root, '.claude/hooks'), { recursive: true });
  const script = join(root, '.claude/hooks/planner-write-guard.mjs');
  copyFileSync(realScript, script);
  chmodSync(script, 0o755);
  copyFileSync(realCommon, join(root, '.claude/hooks/guard-common.mjs'));
  return script;
}

function fixture(context) {
  const root = mkRoot(context, 'devdigest-planner-guard-');
  const script = installScript(root);
  put(root, '.scratch/existing/plan.md', 'Status: draft\n');
  put(root, '.scratch/existing/sdd-run.md', '# SDD run\n');
  put(root, 'server/x.ts', 'export {};\n');
  put(root, 'docs/specs/README.md', '# Specs\n');
  symlinkSync(join(root, 'server'), join(root, '.scratch/escape'), 'dir');
  mkdirSync(join(root, '.scratch/linked'), { recursive: true });
  symlinkSync(join(root, 'server/x.ts'), join(root, '.scratch/linked/plan.md'));
  mkdirSync(join(root, '.scratch/dangling'), { recursive: true });
  symlinkSync(join(root, 'server/missing.ts'), join(root, '.scratch/dangling/plan.md'));
  return { root, script };
}

function runGuard(script, stdin) {
  const result = spawnSync(process.execPath, [script], { input: stdin, encoding: 'utf8', timeout: HOOK_TIMEOUT_MS });
  assert.ifError(result.error);
  return result;
}

function payload(tool, input, cwd) {
  return JSON.stringify({ tool_name: tool, tool_input: input, cwd });
}

function expectAllow(result) {
  assert.equal(result.status, 0, `expected allow, got ${result.status}: ${result.stderr}`);
}

function expectBlock(result, fragment) {
  assert.equal(result.status, 2, `expected block, got ${result.status}: ${result.stdout}`);
  assert.ok(result.stderr.includes(fragment), `stderr should contain ${JSON.stringify(fragment)}:\n${result.stderr}`);
  assert.equal(result.stderr.trim().split('\n').length, 1, `expected one stderr line:\n${result.stderr}`);
}

describe('planner write guard: allowed writes', () => {
  const cases = [
    ['new plan in a new slug folder', 'Write', '.scratch/sdd-workflow-2/plan.md'],
    ['existing plan, Write', 'Write', '.scratch/existing/plan.md'],
    ['existing plan, Edit', 'Edit', '.scratch/existing/plan.md'],
    ['slug with digits and dots', 'Write', '.scratch/v2.1-fix_3/plan.md'],
  ];
  for (const [name, tool, path] of cases) {
    test(name, (context) => {
      const { root, script } = fixture(context);
      expectAllow(runGuard(script, payload(tool, { file_path: join(root, path) }, root)));
    });
  }

  test('new plan when .scratch does not exist yet', (context) => {
    const { root, script } = fixture(context);
    rmSync(join(root, '.scratch'), { recursive: true, force: true });
    expectAllow(runGuard(script, payload('Write', { file_path: join(root, '.scratch/x/plan.md') }, root)));
  });
});

describe('planner write guard: blocked paths', () => {
  const outside = [
    '.scratch/existing/sdd-run.md',
    '.scratch/plan.md',
    '.scratch/x/notes/plan.md',
    '.scratch/x/PLAN.md',
    '.scratch/x/plan.md.bak',
    '.scratch/.hidden/plan.md',
    '.scratch/x/.claude/plan.md',
    '.scratch',
    '.scratch/x',
    '.claude/agents/implementation-planner.md',
    '.claude/hooks/planner-write-guard.mjs',
    '.codex/agents/x.toml',
    'docs/specs/x/plan.md',
    'docs/specs/README.md',
    'server/x.ts',
    'plan.md',
    'AGENTS.md',
    '.scratch-evil/x/plan.md',
    '.scratch/escape/plan.md',
    '.scratch/linked/plan.md',
  ];
  for (const path of outside) {
    test(`blocks ${path}`, (context) => {
      const { root, script } = fixture(context);
      expectBlock(runGuard(script, payload('Write', { file_path: join(root, path) }, root)), OUTSIDE);
    });
  }

  test('blocks /tmp/plan.md', (context) => {
    const { script } = fixture(context);
    expectBlock(runGuard(script, payload('Write', { file_path: '/tmp/.scratch/x/plan.md' }, '/tmp')), OUTSIDE);
  });

  test('blocks the same path in a sibling checkout', (context) => {
    const { root, script } = fixture(context);
    const path = join(dirname(root), `${basename(root)}-other`, '.scratch/x/plan.md');
    expectBlock(runGuard(script, payload('Write', { file_path: path }, root)), OUTSIDE);
  });

  test('blocks when .scratch itself is a symlink out of the root', (context) => {
    const root = mkRoot(context, 'devdigest-planner-guard-link-');
    const outsideDir = mkRoot(context, 'devdigest-planner-guard-outside-');
    const script = installScript(root);
    symlinkSync(outsideDir, join(root, '.scratch'), 'dir');
    expectBlock(runGuard(script, payload('Write', { file_path: join(root, '.scratch/x/plan.md') }, root)), OUTSIDE);
  });

  test('blocks when .scratch is a symlink to another folder in the root', (context) => {
    const root = mkRoot(context, 'devdigest-planner-guard-inner-');
    const script = installScript(root);
    mkdirSync(join(root, 'docs'), { recursive: true });
    symlinkSync(join(root, 'docs'), join(root, '.scratch'), 'dir');
    expectBlock(runGuard(script, payload('Write', { file_path: join(root, '.scratch/x/plan.md') }, root)), OUTSIDE);
  });

  test('blocks a dangling plan.md symlink', (context) => {
    const { root, script } = fixture(context);
    expectBlock(runGuard(script, payload('Write', { file_path: join(root, '.scratch/dangling/plan.md') }, root)), BAD_INPUT);
  });

  test('blocks NotebookEdit outside the plan', (context) => {
    const { root, script } = fixture(context);
    expectBlock(runGuard(script, payload('NotebookEdit', { notebook_path: join(root, 'server/n.ipynb') }, root)), OUTSIDE);
  });

  test('blocks a ".." segment, absolute', (context) => {
    const { root, script } = fixture(context);
    const input = { file_path: `${root}/.scratch/x/../../server/plan.md` };
    expectBlock(runGuard(script, payload('Write', input, root)), DOTDOT);
  });

  test('blocks a harmless ".." segment too', (context) => {
    const { root, script } = fixture(context);
    const input = { file_path: `${root}/.scratch/x/../x/plan.md` };
    expectBlock(runGuard(script, payload('Write', input, root)), DOTDOT);
  });

  test('blocks a relative path', (context) => {
    const { root, script } = fixture(context);
    expectBlock(runGuard(script, payload('Write', { file_path: '.scratch/x/plan.md' }, root)), ABSOLUTE);
  });

  test('blocks a ~ path', (context) => {
    const { root, script } = fixture(context);
    expectBlock(runGuard(script, payload('Write', { file_path: '~/.scratch/x/plan.md' }, root)), ABSOLUTE);
  });
});

describe('planner write guard: bad input', () => {
  const cases = [
    ['missing file_path', () => payload('Write', {}, '/')],
    ['non-string file_path', () => payload('Write', { file_path: 42 }, '/')],
    ['NUL byte in path', (root) => payload('Write', { file_path: `${root}/.scratch/a\0b/plan.md` }, root)],
    ['missing tool_input', () => JSON.stringify({ tool_name: 'Write' })],
    ['invalid JSON', () => '{not json'],
    ['empty stdin', () => ''],
    ['JSON that is not an object', () => '42'],
  ];
  for (const [name, build] of cases) {
    test(name, (context) => {
      const { root, script } = fixture(context);
      expectBlock(runGuard(script, build(root)), BAD_INPUT);
    });
  }
});

describe('implementation-planner agent hook command', () => {
  function hookCommand() {
    const text = readFileSync(agentFile, 'utf8');
    const match = text.match(/^\s*command:\s*'(.*planner-write-guard\.mjs.*)'\s*$/m);
    assert.ok(match, `no single-quoted planner-write-guard "command:" value in ${agentFile}`);
    return match[1];
  }

  function runCommand(root, stdin) {
    const result = spawnSync('sh', ['-c', hookCommand()], {
      input: stdin,
      encoding: 'utf8',
      timeout: HOOK_TIMEOUT_MS,
      env: { ...process.env, CLAUDE_PROJECT_DIR: root },
    });
    assert.ifError(result.error);
    return result;
  }

  const planInput = (root) => payload('Write', { file_path: join(root, '.scratch/x/plan.md') }, root);

  test('allows the plan path', (context) => {
    const { root } = fixture(context);
    expectAllow(runCommand(root, planInput(root)));
  });

  test('blocks a path outside the plan', (context) => {
    const { root } = fixture(context);
    const result = runCommand(root, payload('Write', { file_path: join(root, 'server/x.ts') }, root));
    expectBlock(result, OUTSIDE);
  });

  test('blocks with exit 2 when the script is missing', (context) => {
    const { root, script } = fixture(context);
    rmSync(script);
    assert.equal(runCommand(root, planInput(root)).status, 2);
  });

  test('blocks with exit 2 when the script is not executable', (context) => {
    const { root, script } = fixture(context);
    chmodSync(script, 0o644);
    assert.equal(runCommand(root, planInput(root)).status, 2);
  });

  test('blocks with exit 2 when guard-common.mjs is missing', (context) => {
    const { root } = fixture(context);
    rmSync(join(root, '.claude/hooks/guard-common.mjs'));
    assert.equal(runCommand(root, planInput(root)).status, 2);
  });
});

test('the real planner hook script is executable and starts with a node shebang', () => {
  assert.notEqual(statSync(realScript).mode & 0o111, 0, 'chmod +x planner-write-guard.mjs');
  assert.ok(readFileSync(realScript, 'utf8').startsWith('#!/usr/bin/env node\n'));
});
