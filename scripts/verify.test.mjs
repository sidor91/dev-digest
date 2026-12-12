import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  changedFiles,
  checksFor,
  exitCodeFor,
  formatSummary,
  notesFor,
  parseArgs,
  preflight,
  resolveTimeout,
  runCheck,
  summarizeFailure,
} from './verify.mjs';

const verifyScript = fileURLToPath(new URL('./verify.mjs', import.meta.url));

const labels = (checks) => checks.map((check) => `${check.cwd}: ${check.command.join(' ')}`);

describe('parseArgs', () => {
  test('defaults: base main, no integration, changed files only', () => {
    assert.deepEqual(parseArgs([]), { base: 'main', integration: false, all: false, verbose: false, timeout: null, help: false });
  });

  test('reads --base <ref>, --base=<ref>, --integration, and --all', () => {
    assert.deepEqual(parseArgs(['--base', 'origin/main', '--integration', '--all']), {
      base: 'origin/main',
      integration: true,
      all: true,
      verbose: false,
      timeout: null,
      help: false,
    });
    assert.equal(parseArgs(['--base=feature/x']).base, 'feature/x');
  });

  test('reads --verbose', () => {
    assert.equal(parseArgs(['--verbose']).verbose, true);
  });

  test('reads --help and -h', () => {
    assert.equal(parseArgs(['--help']).help, true);
    assert.equal(parseArgs(['-h']).help, true);
  });

  test('rejects an unknown option and a --base without a value', () => {
    assert.throws(() => parseArgs(['--fast']), /unknown option "--fast"/);
    assert.throws(() => parseArgs(['--base']), /--base needs a ref/);
    assert.throws(() => parseArgs(['--base', '--all']), /--base needs a ref/);
    assert.throws(() => parseArgs(['--base=-x']), /--base needs a ref/);
    assert.throws(() => parseArgs(['--base=']), /--base needs a ref/);
  });

  test('reads --timeout <seconds> and --timeout=<seconds>', () => {
    assert.equal(parseArgs(['--timeout', '30']).timeout, 30);
    assert.equal(parseArgs(['--timeout=5']).timeout, 5);
    for (const bad of [['--timeout'], ['--timeout', '0'], ['--timeout', 'x'], ['--timeout=1.5'], ['--timeout', '-3']]) {
      assert.throws(() => parseArgs(bad), /--timeout needs a whole number of seconds above 0/, bad.join(' '));
    }
  });
});

const CLIENT_CHECKS = ['client: pnpm format:check', 'client: pnpm lint', 'client: pnpm typecheck', 'client: pnpm test'];

describe('checksFor', () => {
  test('client files run the client format check, lint, typecheck, and tests', () => {
    assert.deepEqual(labels(checksFor(['client/src/app/page.tsx'])), CLIENT_CHECKS);
  });

  test('server files run typecheck, unit tests, and the Onion Architecture check', () => {
    assert.deepEqual(labels(checksFor(['server/src/app.ts'])), [
      'server: pnpm typecheck',
      "server: pnpm exec vitest run --exclude **/*.it.test.ts",
      '.: node server/architecture/check.mjs',
      '.: node --test server/architecture/check.test.mjs',
    ]);
  });

  test('--integration adds the server integration lane', () => {
    assert.ok(labels(checksFor(['server/src/app.ts'], { integration: true })).includes('server: pnpm exec vitest run .it.test'));
    assert.ok(!labels(checksFor(['server/src/app.ts'])).includes('server: pnpm exec vitest run .it.test'));
  });

  test('reviewer-core files also run the server typecheck and unit tests, like server-unit.yml', () => {
    assert.deepEqual(labels(checksFor(['reviewer-core/src/run.ts'])), [
      'server: pnpm typecheck',
      "server: pnpm exec vitest run --exclude **/*.it.test.ts",
      'reviewer-core: npm run typecheck',
      'reviewer-core: npm test',
      '.: node server/architecture/check.mjs',
      '.: node --test server/architecture/check.test.mjs',
    ]);
  });

  test('server and reviewer-core together list each check once', () => {
    const result = labels(checksFor(['server/src/a.ts', 'reviewer-core/src/b.ts']));
    assert.equal(new Set(result).size, result.length, `duplicate checks: ${result}`);
    assert.equal(result.filter((label) => label === 'server: pnpm typecheck').length, 1);
  });

  test('server/src/vendor/shared files also run reviewer-core checks, like reviewer-core.yml', () => {
    assert.deepEqual(labels(checksFor(['server/src/vendor/shared/types.ts'])), [
      'server: pnpm typecheck',
      "server: pnpm exec vitest run --exclude **/*.it.test.ts",
      'reviewer-core: npm run typecheck',
      'reviewer-core: npm test',
      '.: node server/architecture/check.mjs',
      '.: node --test server/architecture/check.test.mjs',
    ]);
    assert.ok(!labels(checksFor(['server/src/app.ts'])).includes('reviewer-core: npm test'), 'other server files do not');
  });

  test('e2e files run the e2e typecheck, including e2e/specs flows', () => {
    assert.deepEqual(labels(checksFor(['e2e/run.ts'])), ['e2e: npm run typecheck']);
    assert.deepEqual(labels(checksFor(['e2e/specs/01-boot.flow.json'])), ['e2e: npm run typecheck']);
  });

  test('mcp files run its typecheck and tests only when mcp/ exists', () => {
    assert.deepEqual(labels(checksFor(['mcp/src/index.ts'])), []);
    const checks = checksFor(['mcp/src/index.ts'], { existingDirs: ['mcp'] });
    assert.deepEqual(labels(checks), ['mcp: npm run typecheck', 'mcp: npm run test']);
    assert.deepEqual(
      checks.map((check) => check.script),
      ['typecheck', 'test'],
      'mcp checks name the package.json script they need',
    );
  });

  test('agent files run the agent configuration test', () => {
    for (const file of ['.codex/agents/reviewer.toml', 'AGENTS.md', 'CLAUDE.md', '.claude/skills/sdd/SKILL.md']) {
      assert.deepEqual(labels(checksFor([file])), ['.: node --test .claude/agent-config.test.mjs'], file);
    }
  });

  test('Claude role files also run the hook tests, which read role frontmatter', () => {
    assert.deepEqual(labels(checksFor(['.claude/agents/implementation-planner.md'])), [
      '.: node --test .claude/agent-config.test.mjs',
      '.: node --test .claude/hooks/*.test.mjs',
    ]);
  });

  test('hook files run the agent configuration test and the hook tests', () => {
    assert.deepEqual(labels(checksFor(['.claude/hooks/planner-write-guard.mjs'])), [
      '.: node --test .claude/agent-config.test.mjs',
      '.: node --test .claude/hooks/*.test.mjs',
    ]);
  });

  test('scripts files run the script tests', () => {
    assert.deepEqual(labels(checksFor(['scripts/verify.mjs'])), ['.: node --test scripts/*.test.mjs']);
  });

  test('a workflow file runs the checks of that workflow', () => {
    assert.deepEqual(labels(checksFor(['.github/workflows/client.yml'])), CLIENT_CHECKS);
    assert.deepEqual(labels(checksFor(['.github/workflows/server-unit.yml'])), [
      'server: pnpm typecheck',
      "server: pnpm exec vitest run --exclude **/*.it.test.ts",
    ]);
    assert.deepEqual(labels(checksFor(['.github/workflows/reviewer-core.yml'])), ['reviewer-core: npm run typecheck', 'reviewer-core: npm test']);
  });

  test('server-integration.yml runs the integration lane only with --integration', () => {
    assert.deepEqual(labels(checksFor(['.github/workflows/server-integration.yml'])), []);
    assert.deepEqual(labels(checksFor(['.github/workflows/server-integration.yml'], { integration: true })), [
      'server: pnpm exec vitest run .it.test',
    ]);
  });

  test('other workflow files run nothing', () => {
    assert.deepEqual(labels(checksFor(['.github/workflows/e2e-web.yml', '.github/dependabot.yml'])), []);
  });

  test('package specs, .scratch, and docs run no checks', () => {
    const files = [
      'client/specs/2026-12-06-x/spec.md',
      'server/specs/README.md',
      'reviewer-core/specs/x/spec.md',
      'mcp/specs/x/spec.md',
      '.scratch/x/plan.md',
      'docs/specs/x/spec.md',
      'README.md',
      'TESTING.md',
    ];
    assert.deepEqual(labels(checksFor(files, { existingDirs: ['mcp'] })), []);
  });

  test('package checks need that package installed; the architecture check needs server and reviewer-core', () => {
    const byLabel = new Map(checksFor(['server/a.ts', 'reviewer-core/b.ts', '.claude/x.md']).map((check) => [labels([check])[0], check]));
    // The server compiles against ../reviewer-core/src, so both must be installed.
    assert.deepEqual(byLabel.get('server: pnpm typecheck').needs, ['server', 'reviewer-core']);
    assert.deepEqual(byLabel.get('server: pnpm exec vitest run --exclude **/*.it.test.ts').needs, ['server', 'reviewer-core']);
    assert.deepEqual(byLabel.get('reviewer-core: npm test').needs, ['reviewer-core']);
    assert.deepEqual(byLabel.get('.: node server/architecture/check.mjs').needs, ['server', 'reviewer-core']);
    assert.deepEqual(byLabel.get('.: node --test .claude/agent-config.test.mjs').needs, []);
  });
});

describe('preflight', () => {
  const check = { cwd: 'server', command: ['pnpm', 'typecheck'], needs: ['server'] };

  test('reports SETUP with a pnpm install hint when node_modules is missing', () => {
    const exists = (path) => path === 'server/pnpm-lock.yaml';
    const result = preflight(check, { exists, scripts: () => ({}) });
    assert.equal(result.status, 'SETUP');
    assert.match(result.reason, /server\/node_modules is missing/);
    assert.match(result.reason, /cd server && pnpm install --frozen-lockfile/);
  });

  test('fails with an npm ci hint for a package-lock.json package', () => {
    const exists = (path) => path === 'reviewer-core/package-lock.json';
    const result = preflight({ cwd: 'reviewer-core', command: ['npm', 'test'], needs: ['reviewer-core'] }, { exists, scripts: () => ({}) });
    assert.match(result.reason, /cd reviewer-core && npm ci/);
  });

  test('passes when node_modules exists', () => {
    const exists = (path) => path === 'server/node_modules';
    assert.equal(preflight(check, { exists, scripts: () => ({}) }), null);
  });

  test('skips a check whose package.json script is missing', () => {
    const mcp = { cwd: 'mcp', command: ['npm', 'run', 'test'], needs: ['mcp'], script: 'test' };
    const exists = (path) => path === 'mcp/node_modules';
    const result = preflight(mcp, { exists, scripts: () => ({ typecheck: 'tsc' }) });
    assert.equal(result.status, 'SKIP');
    assert.match(result.reason, /no "test" script/);
  });
});

describe('formatSummary', () => {
  test('prints a Markdown table with one row per check', () => {
    const text = formatSummary([
      { label: 'client: pnpm test', status: 'PASS', seconds: 3.2 },
      { label: 'server: pnpm typecheck', status: 'FAIL', seconds: 1, reason: 'exit 2' },
      { label: 'mcp: npm run test', status: 'SKIP', seconds: 0, reason: 'no "test" script' },
    ]);
    const lines = text.trim().split('\n');
    assert.equal(lines[0], '| Check | Result | Time | Note |');
    assert.equal(lines.length, 5);
    assert.match(lines[2], /^\| client: pnpm test \| PASS \| 3\.2s \|/);
    assert.match(lines[3], /\| FAIL \| 1\.0s \| exit 2 \|$/);
  });

  test('says when no check applies', () => {
    assert.match(formatSummary([]), /No checks apply/);
  });
});

describe('exitCodeFor', () => {
  const r = (...statuses) => statuses.map((status) => ({ status }));

  test('0 when every check passed or was skipped, or none applied', () => {
    assert.equal(exitCodeFor(r('PASS', 'SKIP')), 0);
    assert.equal(exitCodeFor([]), 0);
  });

  test('3 when a package is not installed and nothing failed', () => {
    assert.equal(exitCodeFor(r('PASS', 'SETUP')), 3);
  });

  test('1 when a check failed, even with SETUP results', () => {
    assert.equal(exitCodeFor(r('SETUP', 'FAIL', 'PASS')), 1);
  });
});

describe('summarizeFailure', () => {
  const numbered = (count, mark = {}) =>
    Array.from({ length: count }, (_, i) => mark[i + 1] ?? `line ${i + 1}`).join('\n');

  test('returns short output whole', () => {
    const output = numbered(10);
    assert.equal(summarizeFailure(output), output);
  });

  test('keeps failure lines with context from long output and drops the rest', () => {
    const output = numbered(300, { 150: 'not ok 3 - parses the diff', 220: "src/a.ts(4,2): error TS2322: Type 'x'" });
    const lines = summarizeFailure(output).split('\n');
    assert.ok(lines.includes('not ok 3 - parses the diff'));
    assert.ok(lines.includes("src/a.ts(4,2): error TS2322: Type 'x'"));
    assert.ok(lines.includes('line 148') && lines.includes('line 152'), 'context around the match');
    assert.ok(!lines.includes('line 10') && !lines.includes('line 300'), 'unrelated lines dropped');
    assert.ok(lines.length <= 80, `expected at most 80 lines, actual ${lines.length}`);
  });

  test('matches FAIL and Error: lines', () => {
    const output = numbered(200, { 50: ' FAIL  src/x.test.ts > renders', 120: 'Error: boom' });
    const text = summarizeFailure(output);
    assert.match(text, /FAIL {2}src\/x\.test\.ts/);
    assert.match(text, /Error: boom/);
  });

  test('falls back to the last 80 lines when no line matches', () => {
    const lines = summarizeFailure(numbered(300)).split('\n');
    assert.equal(lines.length, 80);
    assert.equal(lines[0], 'line 221');
    assert.equal(lines.at(-1), 'line 300');
  });

  test('caps many matches at 80 lines', () => {
    const marks = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [i * 3 + 1, `not ok ${i}`]));
    assert.ok(summarizeFailure(numbered(300, marks)).split('\n').length <= 80);
  });
});

describe('runCheck', () => {
  function logDir(context) {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'devdigest-verify-test-')));
    context.after(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
  }
  const node = (id, code) => ({ id, cwd: '.', command: [process.execPath, '-e', code], needs: [] });

  test('writes the output of a passing check to its log and prints nothing', (context) => {
    const dir = logDir(context);
    // Over 1 MiB, past spawnSync's default maxBuffer.
    const result = runCheck(node('big', "process.stdout.write('x'.repeat(2 * 1024 * 1024))"), { root: dir, logDir: dir, verbose: false });
    assert.equal(result.status, 'PASS');
    assert.equal(result.excerpt, undefined);
    assert.equal(readFileSync(join(dir, 'big.log'), 'utf8').length, 2 * 1024 * 1024);
  });

  test('returns an excerpt and the log path for a failing check', (context) => {
    const dir = logDir(context);
    const code = "console.log('ok 1 - a'); console.error('Error: boom'); process.exit(3)";
    const result = runCheck(node('bad', code), { root: dir, logDir: dir, verbose: false });
    assert.equal(result.status, 'FAIL');
    assert.equal(result.reason, `exit 3; log ${join(dir, 'bad.log')}`);
    assert.match(result.excerpt, /Error: boom/);
    assert.ok(existsSync(join(dir, 'bad.log')));
  });

  test('reports a command that cannot start as FAIL', (context) => {
    const dir = logDir(context);
    const result = runCheck({ id: 'none', cwd: '.', command: ['devdigest-no-such-command'], needs: [] }, { root: dir, logDir: dir, verbose: false });
    assert.equal(result.status, 'FAIL');
    assert.match(result.reason, /cannot start devdigest-no-such-command: ENOENT/);
  });
});

describe('notesFor', () => {
  const NOTE = /browser e2e \(e2e-web\.yml\) is not run/;

  test('notes that browser e2e is not run when client, server, or e2e changed', () => {
    for (const file of ['client/src/a.tsx', 'server/src/a.ts', 'e2e/run.ts', '.github/workflows/e2e-web.yml']) {
      const notes = notesFor([file]);
      assert.equal(notes.length, 1, file);
      assert.match(notes[0], NOTE);
    }
  });

  test('no note for spec-only, reviewer-core, or agent changes', () => {
    assert.deepEqual(notesFor(['client/specs/x/spec.md', 'server/specs/README.md', 'reviewer-core/src/a.ts', 'AGENTS.md']), []);
  });
});

describe('usage text', () => {
  test('the usage line lists --verbose', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(new URL('./verify.mjs', import.meta.url), 'utf8');
    assert.match(source, /Usage: scripts\/verify\.sh \[--base <ref>\] \[--integration\] \[--all\] \[--verbose\] \[--timeout <seconds>\]/);
    const wrapper = readFileSync(new URL('./verify.sh', import.meta.url), 'utf8');
    assert.match(wrapper, /--verbose/);
    assert.match(wrapper, /--timeout <seconds>/);
    assert.match(wrapper, /VERIFY_TIMEOUT_SECONDS/);
  });
});

describe('resolveTimeout', () => {
  test('defaults to 900 seconds per check', () => {
    assert.equal(resolveTimeout({ timeout: null }, {}), 900);
  });

  test('reads VERIFY_TIMEOUT_SECONDS, and --timeout wins over it', () => {
    assert.equal(resolveTimeout({ timeout: null }, { VERIFY_TIMEOUT_SECONDS: '60' }), 60);
    assert.equal(resolveTimeout({ timeout: 30 }, { VERIFY_TIMEOUT_SECONDS: '60' }), 30);
  });

  test('rejects an invalid VERIFY_TIMEOUT_SECONDS', () => {
    assert.throws(() => resolveTimeout({ timeout: null }, { VERIFY_TIMEOUT_SECONDS: 'x' }), /VERIFY_TIMEOUT_SECONDS needs a whole number/);
  });
});

describe('runCheck timeout', () => {
  test('a check that never ends is killed and reported as timed out', (context) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'devdigest-verify-timeout-')));
    context.after(() => rmSync(dir, { recursive: true, force: true }));
    // runCheck is synchronous, so it runs in a child; the outer timeout keeps
    // this test from hanging if the check is never stopped.
    const code = `
      import { runCheck } from ${JSON.stringify(new URL('./verify.mjs', import.meta.url).href)};
      const item = { id: 'spin', cwd: '.', command: [process.execPath, '-e', 'for(;;){}'], needs: [] };
      const result = runCheck(item, { root: ${JSON.stringify(dir)}, logDir: ${JSON.stringify(dir)}, verbose: false, timeoutSeconds: 1 });
      process.stdout.write(JSON.stringify(result));`;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 15000, killSignal: 'SIGKILL' });
    assert.equal(child.status, 0, `runCheck did not return within 15s (signal ${child.signal}): ${child.stderr}`);
    const result = JSON.parse(child.stdout);
    assert.equal(result.status, 'FAIL');
    assert.equal(result.reason, `timed out after 1s; log ${join(dir, 'spin.log')}`);
  });
});

describe('changedFiles', () => {
  function git(cwd, ...args) {
    const result = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    });
    assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
  }
  const write = (dir, file, text = 'x\n') => {
    mkdirSync(join(dir, file, '..'), { recursive: true });
    writeFileSync(join(dir, file), text);
  };

  test('lists committed, staged, unstaged, untracked, deleted, and both sides of renamed files', (context) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'devdigest-verify-git-')));
    context.after(() => rmSync(dir, { recursive: true, force: true }));
    git(dir, 'init', '-q', '-b', 'main');
    for (const file of ['base.md', 'old/name.ts', 'staged.ts', 'unstaged.ts', 'gone.ts', 'same.ts']) write(dir, file);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'base');
    git(dir, 'checkout', '-q', '-b', 'feature');
    write(dir, 'client/new.tsx');
    mkdirSync(join(dir, 'server'), { recursive: true });
    git(dir, 'mv', 'old/name.ts', 'server/new-name.ts');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'feature');
    write(dir, 'staged.ts', 'changed\n');
    git(dir, 'add', 'staged.ts');
    git(dir, 'rm', '-q', 'gone.ts');
    write(dir, 'unstaged.ts', 'changed\n');
    write(dir, 'untracked dir/file.md');

    assert.deepEqual(changedFiles(dir, 'main'), [
      'client/new.tsx',
      'gone.ts',
      'old/name.ts',
      'server/new-name.ts',
      'staged.ts',
      'unstaged.ts',
      'untracked dir/file.md',
    ]);
  });
});

describe('command line errors', () => {
  test('exits with 2 when --base names no ref', () => {
    const result = spawnSync(process.execPath, [verifyScript, '--base', 'no-such-ref'], { encoding: 'utf8' });
    assert.equal(result.status, 2, result.stdout);
    assert.match(result.stderr, /no-such-ref/);
  });

  test('exits with 2 for --base=-x and for an unknown option', () => {
    for (const args of [['--base=-x'], ['--fast']]) {
      const result = spawnSync(process.execPath, [verifyScript, ...args], { encoding: 'utf8' });
      assert.equal(result.status, 2, args.join(' '));
      assert.match(result.stderr, /Usage: scripts\/verify\.sh/);
    }
  });
});
