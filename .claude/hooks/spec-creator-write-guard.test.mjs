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

const realScript = fileURLToPath(new URL('spec-creator-write-guard.mjs', import.meta.url));
const realCommon = fileURLToPath(new URL('guard-common.mjs', import.meta.url));
const agentFile = fileURLToPath(new URL('../agents/spec-creator.md', import.meta.url));

// Stable fragments of the stderr reasons.
const OUTSIDE = 'may write only inside';
const DOTDOT = '".." segments';
const TEMPLATE = 'templates or folder READMEs';
const SETTLED_ADR = 'may edit only proposed ADRs';
const BAD_INPUT = 'could not check this write';
const HIDDEN_OR_AGENT = 'may not write hidden files or agent instruction files';
const MARKDOWN_ONLY = 'may write only Markdown (.md) files';
const ABSOLUTE = 'requires an absolute file path';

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
  const script = join(root, '.claude/hooks/spec-creator-write-guard.mjs');
  copyFileSync(realScript, script);
  chmodSync(script, 0o755);
  copyFileSync(realCommon, join(root, '.claude/hooks/guard-common.mjs'));
  return script;
}

function fixture(context) {
  const root = mkRoot(context, 'devdigest-spec-guard-');
  const script = installScript(root);
  for (const dir of ['prd', 'specs', 'adr']) {
    mkdirSync(join(root, 'docs', dir), { recursive: true });
    put(root, `docs/${dir}/_template.md`, '# template\n');
  }
  mkdirSync(join(root, 'server'), { recursive: true });
  put(root, 'docs/specs/README.md', '# Specs\n');
  put(root, 'docs/prd/README.md', '# PRDs\n');
  put(root, 'docs/adr/README.md', '# ADRs\n');
  put(root, 'docs/adr/0001-a.md', '# ADR-0001: a\n\nStatus: accepted\n');
  put(root, 'docs/adr/0002-b.md', '# ADR-0002: b\n\nStatus: proposed\n');
  put(root, 'docs/adr/0003-c.md', '# ADR-0003: c\n\nStatus: deprecated\n');
  put(root, 'docs/adr/0004-d.md', '# ADR-0004: d\n\nStatus: superseded by ADR-0005\n');
  put(root, 'docs/adr/0005-e.md', '# ADR-0005: e\n\nStatus: Accepted\n');
  put(root, 'docs/adr/0006-f.md', '# ADR-0006: f\n\nNo status here.\n');
  put(root, 'server/x.ts', 'export {};\n');
  put(root, 'client/specs/README.md', '# Client specs\n');
  put(root, 'server/specs/README.md', '# Server specs\n');
  put(root, 'reviewer-core/specs/README.md', '# Reviewer-core specs\n');
  put(root, 'e2e/specs/01-x.flow.json', '{}\n');
  mkdirSync(join(root, 'server/src/modules/m/specs'), { recursive: true });
  mkdirSync(join(root, 'scripts/specs'), { recursive: true });
  // No mcp/ in the default fixture.
  symlinkSync(join(root, 'server'), join(root, 'docs/specs/escape'), 'dir');
  symlinkSync(join(root, 'server/x.ts'), join(root, 'docs/specs/link.md'));
  symlinkSync('0001-a.md', join(root, 'docs/adr/0007-link.md'));
  symlinkSync(join(root, 'server/missing.ts'), join(root, 'docs/specs/dangling.md'));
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

// fragment: one string, a list (any of them), or null (exit code only).
function expectBlock(result, fragment) {
  assert.equal(result.status, 2, `expected block, got ${result.status}: ${result.stdout}`);
  if (fragment === null) return;
  const options = [fragment].flat();
  assert.ok(
    options.some((option) => result.stderr.includes(option)),
    `stderr should contain one of ${JSON.stringify(options)}:\n${result.stderr}`,
  );
}

const rel = (path) => (root) => ({ path, cwd: root });
const abs = (path) => (root) => ({ path: join(root, path), cwd: root });

describe('spec-creator write guard: allowed writes', () => {
  const cases = [
    ['spec.md, absolute', 'Write', abs('docs/specs/2026-12-05-x/spec.md')],
    ['PRD', 'Write', abs('docs/prd/review-insights.md')],
    ['existing proposed ADR, Write', 'Write', abs('docs/adr/0002-b.md')],
    ['existing proposed ADR, Edit', 'Edit', abs('docs/adr/0002-b.md')],
    ['new ADR', 'Write', abs('docs/adr/0008-new.md')],
    ['designs note with missing parents', 'Write', abs('docs/specs/2026-12-05-x/designs/notes.md')],
    ['README inside a spec folder', 'Write', abs('docs/specs/2026-12-05-x/README.md')],
  ];
  for (const [name, tool, build] of cases) {
    test(name, (context) => {
      const { root, script } = fixture(context);
      const { path, cwd } = build(root);
      expectAllow(runGuard(script, payload(tool, { file_path: path }, cwd)));
    });
  }

});

describe('spec-creator write guard: blocked paths', () => {
  const cases = [
    ['server file', abs('server/x.ts'), OUTSIDE],
    ['".." escape, absolute', (root) => ({ path: `${root}/docs/specs/../../server/x.ts`, cwd: root }), DOTDOT],
    ['".." escape, relative', rel('docs/specs/../../server/x.ts'), DOTDOT],
    ['harmless ".." segment still blocked', (root) => ({ path: `${root}/docs/specs/a/../b.md`, cwd: root }), DOTDOT],
    ['sibling folder docs/specs-evil', abs('docs/specs-evil/x.md'), OUTSIDE],
    ['docs/x.md', abs('docs/x.md'), OUTSIDE],
    ['docs/specs folder itself', abs('docs/specs'), OUTSIDE],
    ['/tmp path', () => ({ path: '/tmp/x.md', cwd: '/tmp' }), OUTSIDE],
    [
      'sibling checkout path',
      (root) => ({ path: join(dirname(root), `${basename(root)}-other`, 'docs/specs/x.md'), cwd: root }),
      OUTSIDE,
    ],
    ['symlinked directory escape', abs('docs/specs/escape/x.ts'), OUTSIDE],
    ['symlinked file escape', abs('docs/specs/link.md'), OUTSIDE],
    ['dangling symlink', abs('docs/specs/dangling.md'), BAD_INPUT],
  ];
  for (const [name, build, fragment] of cases) {
    test(name, (context) => {
      const { root, script } = fixture(context);
      const { path, cwd } = build(root);
      expectBlock(runGuard(script, payload('Write', { file_path: path }, cwd)), fragment);
    });
  }

  test('NotebookEdit notebook_path outside the allowed folders', (context) => {
    const { root, script } = fixture(context);
    const input = { notebook_path: join(root, 'server/n.ipynb') };
    expectBlock(runGuard(script, payload('NotebookEdit', input, root)), OUTSIDE);
  });

  test('docs/specs that is itself a symlink out of the root', (context) => {
    const root = mkRoot(context, 'devdigest-spec-guard-link-');
    const outside = mkRoot(context, 'devdigest-spec-guard-outside-');
    const script = installScript(root);
    mkdirSync(join(root, 'docs'), { recursive: true });
    symlinkSync(outside, join(root, 'docs/specs'), 'dir');
    for (const path of ['docs/specs/2026-12-05-x/spec.md', 'docs/specs/x.md']) {
      expectBlock(runGuard(script, payload('Write', { file_path: join(root, path) }, root)), OUTSIDE);
    }
  });
});

describe('spec-creator write guard: relative paths', () => {
  const cases = [
    ['file_path relative to an absolute cwd', 'Write', { file_path: 'docs/specs/2026-12-05-x/spec.md' }, (root) => root],
    ['notebook_path relative to an absolute cwd', 'NotebookEdit', { notebook_path: 'docs/specs/x.md' }, (root) => root],
    ['~ path', 'Write', { file_path: '~/x.md' }, (root) => join(root, 'docs/specs')],
  ];
  for (const [name, tool, input, cwd] of cases) {
    test(name, (context) => {
      const { root, script } = fixture(context);
      expectBlock(runGuard(script, payload(tool, input, cwd(root))), ABSOLUTE);
    });
  }
});

describe('spec-creator write guard: hidden and agent instruction files', () => {
  const cases = [
    'docs/specs/x/.claude/skills/evil/SKILL.md',
    'docs/specs/x/.claude/agents/evil.md',
    'docs/specs/.hidden.md',
    'docs/specs/x/CLAUDE.md',
    'docs/specs/x/claude.md',
    'docs/specs/x/CLAUDE.local.md',
    'docs/specs/x/AGENTS.md',
    'docs/adr/CLAUDE.md',
  ];
  for (const path of cases) {
    test(path, (context) => {
      const { root, script } = fixture(context);
      expectBlock(runGuard(script, payload('Write', { file_path: join(root, path) }, root)), HIDDEN_OR_AGENT);
    });
  }
});

describe('spec-creator write guard: Markdown only', () => {
  const cases = [
    'docs/prd/x.sh',
    'docs/specs/x/designs/notes.txt',
    'docs/specs/x/spec',
    'docs/specs/x/n.ipynb',
  ];
  for (const path of cases) {
    test(path, (context) => {
      const { root, script } = fixture(context);
      expectBlock(runGuard(script, payload('Write', { file_path: join(root, path) }, root)), MARKDOWN_ONLY);
    });
  }

  test('NotebookEdit of an .ipynb inside an allowed folder', (context) => {
    const { root, script } = fixture(context);
    const input = { notebook_path: join(root, 'docs/specs/2026-12-05-x/n.ipynb') };
    expectBlock(runGuard(script, payload('NotebookEdit', input, root)), MARKDOWN_ONLY);
  });

  test('upper-case .MD extension is writable', (context) => {
    const { root, script } = fixture(context);
    expectAllow(runGuard(script, payload('Write', { file_path: join(root, 'docs/specs/x/NOTES.MD') }, root)));
  });
});

describe('spec-creator write guard: protected files', () => {
  const cases = [
    'docs/specs/_template.md',
    'docs/prd/_template.md',
    'docs/adr/_template.md',
    'docs/specs/2026-12-05-x/_template.md',
    'docs/specs/README.md',
    'docs/prd/README.md',
    'docs/adr/README.md',
  ];
  for (const path of cases) {
    test(path, (context) => {
      const { root, script } = fixture(context);
      expectBlock(runGuard(script, payload('Write', { file_path: join(root, path) }, root)), TEMPLATE);
    });
  }
});

describe('spec-creator write guard: settled ADRs', () => {
  const adrs = [
    ['0001-a.md', 'accepted'],
    ['0003-c.md', 'deprecated'],
    ['0004-d.md', 'superseded'],
    ['0005-e.md', 'Accepted'],
    ['0006-f.md', 'missing'],
    ['0007-link.md', 'symlink to an accepted ADR'],
  ];
  for (const tool of ['Write', 'Edit']) {
    for (const [file, label] of adrs) {
      test(`${tool} ${file} (${label})`, (context) => {
        const { root, script } = fixture(context);
        const result = runGuard(script, payload(tool, { file_path: join(root, 'docs/adr', file) }, root));
        expectBlock(result, SETTLED_ADR);
      });
    }
  }
});

describe('spec-creator write guard: bad input', () => {
  const cases = [
    ['missing file_path', () => payload('Write', {}, '/')],
    ['non-string file_path', () => payload('Write', { file_path: 42 }, '/')],
    ['NUL byte in path', (root) => payload('Write', { file_path: `${root}/docs/specs/a\0b.md` }, root)],
    ['relative path without cwd', () => JSON.stringify({ tool_name: 'Write', tool_input: { file_path: 'docs/specs/x.md' } }), [BAD_INPUT, ABSOLUTE]],
    ['invalid JSON', () => '{not json'],
    ['empty stdin', () => ''],
  ];
  for (const [name, build, fragment = BAD_INPUT] of cases) {
    test(name, (context) => {
      const { root, script } = fixture(context);
      expectBlock(runGuard(script, build(root)), fragment);
    });
  }
});

describe('spec-creator write guard: package specs folders', () => {
  const allow = [
    'server/specs/2026-12-06-x/spec.md',
    'client/specs/2026-12-06-x/spec.md',
    'reviewer-core/specs/2026-12-06-x/designs/notes.md',
    'server/specs/2026-12-06-x/README.md',
  ];
  for (const path of allow) {
    test(`allows ${path}`, (context) => {
      const { root, script } = fixture(context);
      expectAllow(runGuard(script, payload('Write', { file_path: join(root, path) }, root)));
    });
  }

  test('allows mcp/specs once that folder exists', (context) => {
    const { root, script } = fixture(context);
    mkdirSync(join(root, 'mcp/specs'), { recursive: true });
    expectAllow(runGuard(script, payload('Write', { file_path: join(root, 'mcp/specs/2026-12-06-x/spec.md') }, root)));
  });

  const outside = [
    'server/src/x.md',
    'server/x.md',
    'server/specs',
    'server/specs-evil/x.md',
    'e2e/specs/2026-12-06-x/spec.md',
    'e2e/specs/01-x.flow.json',
    'server/src/modules/m/specs/x.md',
    'scripts/specs/x.md',
    'mcp/specs/x/spec.md',
  ];
  for (const path of outside) {
    test(`blocks ${path} as outside`, (context) => {
      const { root, script } = fixture(context);
      expectBlock(runGuard(script, payload('Write', { file_path: join(root, path) }, root)), OUTSIDE);
    });
  }

  test('blocks mcp/specs/x/spec.md when mcp/ exists without mcp/specs/', (context) => {
    const { root, script } = fixture(context);
    mkdirSync(join(root, 'mcp'), { recursive: true });
    expectBlock(runGuard(script, payload('Write', { file_path: join(root, 'mcp/specs/x/spec.md') }, root)), OUTSIDE);
  });

  test('blocks a ".." segment that leaves the package specs folder', (context) => {
    const { root, script } = fixture(context);
    const input = { file_path: `${root}/server/specs/../src/x.md` };
    expectBlock(runGuard(script, payload('Write', input, root)), DOTDOT);
  });

  const protectedFiles = [
    'server/specs/README.md',
    'client/specs/README.md',
    'reviewer-core/specs/readme.md',
    'server/specs/_template.md',
    'server/specs/2026-12-06-x/_template.md',
  ];
  for (const path of protectedFiles) {
    test(`blocks template or folder README ${path}`, (context) => {
      const { root, script } = fixture(context);
      expectBlock(runGuard(script, payload('Write', { file_path: join(root, path) }, root)), TEMPLATE);
    });
  }

  const hidden = [
    'server/specs/x/AGENTS.md',
    'server/specs/x/CLAUDE.md',
    'client/specs/.hidden.md',
    'server/specs/x/.claude/agents/evil.md',
  ];
  for (const path of hidden) {
    test(`blocks hidden or agent file ${path}`, (context) => {
      const { root, script } = fixture(context);
      expectBlock(runGuard(script, payload('Write', { file_path: join(root, path) }, root)), HIDDEN_OR_AGENT);
    });
  }

  for (const path of ['server/specs/x/notes.txt', 'server/specs/x/spec']) {
    test(`blocks non-Markdown ${path}`, (context) => {
      const { root, script } = fixture(context);
      expectBlock(runGuard(script, payload('Write', { file_path: join(root, path) }, root)), MARKDOWN_ONLY);
    });
  }

  test('blocks NotebookEdit of an .ipynb in a package specs folder', (context) => {
    const { root, script } = fixture(context);
    const input = { notebook_path: join(root, 'server/specs/x/n.ipynb') };
    expectBlock(runGuard(script, payload('NotebookEdit', input, root)), MARKDOWN_ONLY);
  });

  test('blocks a relative path into a package specs folder', (context) => {
    const { root, script } = fixture(context);
    expectBlock(runGuard(script, payload('Write', { file_path: 'server/specs/x/spec.md' }, root)), ABSOLUTE);
  });

  test('server/specs that is a symlink out of the root stays blocked', (context) => {
    const root = mkRoot(context, 'devdigest-spec-guard-pkglink-');
    const outsideDir = mkRoot(context, 'devdigest-spec-guard-pkgoutside-');
    const script = installScript(root);
    mkdirSync(join(root, 'server'), { recursive: true });
    symlinkSync(outsideDir, join(root, 'server/specs'), 'dir');
    const input = { file_path: join(root, 'server/specs/2026-12-06-x/spec.md') };
    expectBlock(runGuard(script, payload('Write', input, root)), OUTSIDE);
  });

  test('client/specs that is a symlink to client/src stays blocked', (context) => {
    const { root, script } = fixture(context);
    mkdirSync(join(root, 'client/src'), { recursive: true });
    rmSync(join(root, 'client/specs'), { recursive: true, force: true });
    symlinkSync(join(root, 'client/src'), join(root, 'client/specs'), 'dir');
    expectBlock(runGuard(script, payload('Write', { file_path: join(root, 'client/specs/x.md') }, root)), OUTSIDE);
  });
});

describe('spec-creator agent hook command', () => {
  function hookCommand() {
    const match = readFileSync(agentFile, 'utf8').match(/^\s*command:\s*'(.*)'\s*$/m);
    assert.ok(match, `no single-quoted "command:" value in ${agentFile}`);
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

  const allowedInput = (root) => payload('Write', { file_path: join(root, 'docs/specs/2026-12-05-x/spec.md') }, root);

  test('allows an in-scope path', (context) => {
    const { root } = fixture(context);
    expectAllow(runCommand(root, allowedInput(root)));
  });

  test('blocks with exit 2 when the script is missing', (context) => {
    const { root, script } = fixture(context);
    rmSync(script);
    assert.equal(runCommand(root, allowedInput(root)).status, 2);
  });

  test('blocks with exit 2 when the script is not executable', (context) => {
    const { root, script } = fixture(context);
    chmodSync(script, 0o644);
    assert.equal(runCommand(root, allowedInput(root)).status, 2);
  });

  test('blocks with exit 2 when guard-common.mjs is missing', (context) => {
    const { root } = fixture(context);
    rmSync(join(root, '.claude/hooks/guard-common.mjs'));
    assert.equal(runCommand(root, allowedInput(root)).status, 2);
  });
});

test('the real hook script is executable and starts with a node shebang', () => {
  assert.notEqual(statSync(realScript).mode & 0o111, 0, 'chmod +x spec-creator-write-guard.mjs');
  assert.ok(readFileSync(realScript, 'utf8').startsWith('#!/usr/bin/env node\n'));
});
