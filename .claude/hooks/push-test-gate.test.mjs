import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as core from './push-test-gate-core.mjs';

// A hook that hangs fails its own test instead of stalling the whole run.
const HOOK_TIMEOUT_MS = 20_000;

const realScript = fileURLToPath(new URL('push-test-gate.mjs', import.meta.url));
const realCore = fileURLToPath(new URL('push-test-gate-core.mjs', import.meta.url));
const realCommon = fileURLToPath(new URL('guard-common.mjs', import.meta.url));
const realPrePush = fileURLToPath(new URL('../../.githooks/pre-push', import.meta.url));

// The command T3 registers in .claude/settings.json.
const HOOK_COMMAND = 'node "$CLAUDE_PROJECT_DIR"/.claude/hooks/push-test-gate.mjs || exit 2';

// Stable fragments of the stderr reasons.
const BAD_INPUT = 'could not check this command';

// A stand-in for scripts/verify.sh. It records each run (directory, number of
// arguments, the pnpm variable) in $STUB_LOG, prints $STUB_TABLE, and exits
// with $STUB_EXIT or ends itself with $STUB_SIGNAL. Tests never run the real
// scripts/verify.sh.
const STUB = `#!/bin/sh
printf 'cwd=%s args=%s deps=%s\\n' "$(pwd -P)" "$#" "$pnpm_config_verify_deps_before_run" >> "$STUB_LOG"
if [ -n "$STUB_TABLE" ] && [ -f "$STUB_TABLE" ]; then cat "$STUB_TABLE"; fi
if [ -n "$STUB_SIGNAL" ]; then kill -"$STUB_SIGNAL" $$; fi
exit "\${STUB_EXIT:-0}"
`;

function git(cwd, ...args) {
  const result = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout;
}

// A temporary folder holding `main`, a git repository with the gate's files
// and the stub verify script committed, so worktrees get them too.
function fixture(context) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'devdigest-push-gate-')));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const main = join(root, 'main');
  mkdirSync(join(main, '.claude/hooks'), { recursive: true });
  mkdirSync(join(main, 'scripts'), { recursive: true });
  git(root, 'init', '-q', '-b', 'main', main);
  const script = join(main, '.claude/hooks/push-test-gate.mjs');
  copyFileSync(realScript, script);
  chmodSync(script, 0o755);
  copyFileSync(realCore, join(main, '.claude/hooks/push-test-gate-core.mjs'));
  copyFileSync(realCommon, join(main, '.claude/hooks/guard-common.mjs'));
  writeFileSync(join(main, 'scripts/verify.sh'), STUB);
  chmodSync(join(main, 'scripts/verify.sh'), 0o755);
  git(main, 'add', '-A');
  git(main, 'commit', '-q', '-m', 'init');
  return { root, main, script, log: join(root, 'stub.log'), table: join(root, 'table.txt') };
}

function runHook(fx, stdin, { exit = 0, table, signal, args = [], cwd = fx.root, env = {} } = {}) {
  if (table !== undefined) writeFileSync(fx.table, table);
  const result = spawnSync(process.execPath, [fx.script, ...args], {
    input: stdin,
    cwd,
    encoding: 'utf8',
    timeout: HOOK_TIMEOUT_MS,
    env: {
      ...process.env,
      ...env,
      STUB_LOG: fx.log,
      STUB_EXIT: String(exit),
      STUB_TABLE: table === undefined ? '' : fx.table,
      STUB_SIGNAL: signal ?? '',
    },
  });
  assert.ifError(result.error);
  return result;
}

const bash = (command, cwd) => JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd });

// The runs of the stub verify script, one line each.
function stubRuns(fx) {
  return existsSync(fx.log) ? readFileSync(fx.log, 'utf8').trim().split('\n') : [];
}

function expectAllow(result) {
  assert.equal(result.status, 0, `expected allow, got ${result.status}: ${result.stderr}`);
  assert.equal(result.stderr, '', 'an allowed command prints nothing to stderr');
}

function expectBlock(result, fragment) {
  assert.equal(result.status, 2, `expected block, got ${result.status}: ${result.stderr}`);
  assert.ok(result.stderr.includes(fragment), `stderr should contain ${JSON.stringify(fragment)}:\n${result.stderr}`);
}

describe('AC-7: bad input or an internal failure blocks (fail closed)', () => {
  const inputs = [
    ['stdin that is not JSON', 'not json'],
    ['a JSON value that is not an object', '"git push"'],
    ['JSON null', 'null'],
    ['no tool_input', JSON.stringify({ tool_name: 'Bash', cwd: '/' })],
    ['no command', JSON.stringify({ tool_name: 'Bash', tool_input: {}, cwd: '/' })],
    ['a command that is not a string', JSON.stringify({ tool_name: 'Bash', tool_input: { command: ['git', 'push'] }, cwd: '/' })],
  ];
  for (const [name, stdin] of inputs) {
    test(`blocks ${name} without running the tests`, (context) => {
      const fx = fixture(context);
      const result = runHook(fx, stdin);
      // Unreadable input blocks with one reason line.
      expectBlock(result, BAD_INPUT);
      assert.equal(result.stderr.trim().split('\n').length, 1, `expected one stderr line:\n${result.stderr}`);
      // The test command does not run.
      assert.deepEqual(stubRuns(fx), []);
    });
  }

  test('a missing core module blocks through the registered command', (context) => {
    const fx = fixture(context);
    rmSync(join(fx.main, '.claude/hooks/push-test-gate-core.mjs'));
    const result = spawnSync('sh', ['-c', HOOK_COMMAND], {
      input: bash('git push', fx.main),
      encoding: 'utf8',
      timeout: HOOK_TIMEOUT_MS,
      env: { ...process.env, CLAUDE_PROJECT_DIR: fx.main, STUB_LOG: fx.log },
    });
    // Node fails to load the gate, and "|| exit 2" still blocks.
    assert.equal(result.status, 2);
    assert.deepEqual(stubRuns(fx), []);
  });

  test('a missing guard-common.mjs blocks through the registered command', (context) => {
    const fx = fixture(context);
    rmSync(join(fx.main, '.claude/hooks/guard-common.mjs'));
    const result = spawnSync('sh', ['-c', HOOK_COMMAND], {
      input: bash('git push', fx.main),
      encoding: 'utf8',
      timeout: HOOK_TIMEOUT_MS,
      env: { ...process.env, CLAUDE_PROJECT_DIR: fx.main, STUB_LOG: fx.log },
    });
    // Node fails to load the gate, and "|| exit 2" still blocks.
    assert.equal(result.status, 2);
    assert.deepEqual(stubRuns(fx), []);
  });
});

describe('AC-1, AC-2: a push runs the fixed test command first', () => {
  test('runs scripts/verify.sh with no arguments from the checkout root and allows on exit 0', (context) => {
    const fx = fixture(context);
    const result = runHook(fx, bash('git push origin main', fx.main), { exit: 0 });
    // Exit 0 of the test command lets the push run unchanged.
    expectAllow(result);
    // The test command ran once, from the checkout root, with no arguments and the fixed pnpm variable.
    assert.deepEqual(stubRuns(fx), [`cwd=${fx.main} args=0 deps=false`]);
  });
});

// Output in the shape scripts/verify.mjs prints: excerpts of failed checks,
// then the final summary table and a closing line.
const LOG_DIR = '/var/folders/ab/T/devdigest-verify-4242';
const FAILED_OUTPUT = `
==> server: pnpm typecheck: FAIL (exit 2; log ${LOG_DIR}/serverTypecheck.log)
| excerpt row | FAIL | 0.0s | exit 1; log /tmp/excerpt.log |
src/app.ts(3,1): error TS2322: Type 'string' is not assignable to type 'number'.

| Check | Result | Time | Note |
| --- | --- | --- | --- |
| .: node --test .claude/hooks/*.test.mjs | PASS | 6.0s |  |
| server: pnpm typecheck | FAIL | 3.7s | exit 2; log ${LOG_DIR}/serverTypecheck.log |
| server: pnpm exec vitest run --exclude **/*.it.test.ts | FAIL | 900.0s | timed out after 900s; log ${LOG_DIR}/serverUnit.log |
| client: pnpm lint | SKIP | 0.0s | no "lint" script in client/package.json |
verify: 2 check(s) failed
`;

describe('AC-3: exit 1 blocks with the failed checks and their log paths', () => {
  test('names each FAIL row of the final summary table with its log path', (context) => {
    const fx = fixture(context);
    const result = runHook(fx, bash('git push', fx.main), { exit: 1, table: FAILED_OUTPUT });
    // A failed check blocks the push.
    expectBlock(result, 'scripts/verify.sh failed (exit 1)');
    // Each failed check is named with its log path.
    for (const fragment of [
      `server: pnpm typecheck (log ${LOG_DIR}/serverTypecheck.log)`,
      `server: pnpm exec vitest run --exclude **/*.it.test.ts (log ${LOG_DIR}/serverUnit.log)`,
    ]) {
      assert.ok(result.stderr.includes(fragment), `stderr should contain ${JSON.stringify(fragment)}:\n${result.stderr}`);
    }
    // Passed and skipped checks, excerpts and check output stay out of the reason.
    for (const absent of ['hooks', 'client: pnpm lint', 'excerpt', 'TS2322']) {
      assert.ok(!result.stderr.includes(absent), `stderr should not contain ${JSON.stringify(absent)}:\n${result.stderr}`);
    }
  });

  test('still blocks when the summary table has no FAIL row', (context) => {
    const fx = fixture(context);
    const result = runHook(fx, bash('git push', fx.main), { exit: 1, table: 'something went wrong\n' });
    // Exit 1 blocks even when no failed check can be named.
    expectBlock(result, 'scripts/verify.sh failed (exit 1); no failed check found in its summary table');
  });
});

const SETUP_OUTPUT = `
| Check | Result | Time | Note |
| --- | --- | --- | --- |
| server: pnpm typecheck | SETUP | 0.0s | server/node_modules is missing; run \`cd server && pnpm install --frozen-lockfile\` |
| server: pnpm exec vitest run --exclude **/*.it.test.ts | SETUP | 0.0s | server/node_modules is missing; run \`cd server && pnpm install --frozen-lockfile\` |
| reviewer-core: npm test | SETUP | 0.0s | reviewer-core/node_modules is missing; run \`cd reviewer-core && npm ci\` |
| .: node --test .claude/hooks/*.test.mjs | PASS | 6.0s |  |
verify: 3 check(s) need a package install; run the install commands in the table
`;

describe('AC-4: exit 3 blocks with the install commands', () => {
  test('names each install command of the SETUP rows once', (context) => {
    const fx = fixture(context);
    const result = runHook(fx, bash('git push', fx.main), { exit: 3, table: SETUP_OUTPUT });
    // A missing package install blocks the push.
    expectBlock(result, 'a package that scripts/verify.sh needs is not installed (exit 3)');
    // Each install command is named once.
    const lines = result.stderr.split('\n');
    assert.deepEqual(
      lines.filter((line) => line.startsWith('- ')),
      ['- cd server && pnpm install --frozen-lockfile', '- cd reviewer-core && npm ci'],
    );
  });

  test('still blocks when the summary table has no SETUP row', (context) => {
    const fx = fixture(context);
    const result = runHook(fx, bash('git push', fx.main), { exit: 3, table: '' });
    // Exit 3 blocks even when no install command can be named.
    expectBlock(result, 'no install command found in its summary table');
  });
});

describe('AC-5: any other result of the test command blocks with its code or error', () => {
  for (const exit of [2, 7, 255]) {
    test(`exit ${exit} blocks with the exit code`, (context) => {
      const fx = fixture(context);
      // The exit code is named in the reason.
      expectBlock(runHook(fx, bash('git push', fx.main), { exit }), `scripts/verify.sh exited with code ${exit}.`);
    });
  }

  test('a signal blocks with the signal name', (context) => {
    const fx = fixture(context);
    // The signal that ended the test command is named in the reason.
    expectBlock(runHook(fx, bash('git push', fx.main), { signal: 'TERM' }), 'scripts/verify.sh was ended by signal SIGTERM.');
  });

  test('a missing test command blocks with the start error', (context) => {
    const fx = fixture(context);
    rmSync(join(fx.main, 'scripts/verify.sh'));
    // The start error is named in the reason.
    expectBlock(runHook(fx, bash('git push', fx.main)), 'scripts/verify.sh could not start (ENOENT).');
  });

  test('a test command that is not executable blocks with the start error', (context) => {
    const fx = fixture(context);
    chmodSync(join(fx.main, 'scripts/verify.sh'), 0o644);
    // The start error is named in the reason.
    expectBlock(runHook(fx, bash('git push', fx.main)), 'scripts/verify.sh could not start (EACCES).');
  });
});

describe('AC-9: every form of a git push invocation runs the tests', () => {
  const forms = [
    ['a simple command', 'git push'],
    ['after &&', 'npm test && git push origin main'],
    ['after ||', 'false || git push'],
    ['after ;', 'git status; git push'],
    ['after |', 'echo y | git push'],
    ['after a newline', 'git status\ngit push'],
    ['before a redirection and pipe', 'git push 2>&1 | tail -5'],
    ['with git -C', 'git -C . push'],
    ['with git -c', 'git -c push.default=current push'],
    ['with --no-pager and -P', 'git --no-pager -P push'],
    ['with --no-verify', 'git push --no-verify'],
    ['with --force and a refspec', 'git push --force origin HEAD:main'],
    ['with a path to git', '/usr/bin/git push'],
    ['with an environment assignment', 'GIT_TRACE=1 git push'],
    ['after a wrapper command', 'env GIT_TRACE=1 git push'],
    ['with a quoted subcommand', 'git "push"'],
    ['with an escaped word', 'g\\it pu\\sh'],
    ['in a subshell', '(git push)'],
    ['in a command substitution', 'echo $(git push)'],
    ['in backticks', 'echo `git push`'],
    ['in a substitution inside double quotes', 'echo "result: $(git push)"'],
    ['in sh -c', "sh -c 'git push'"],
    ['in bash -lc', 'bash -lc "git status && git push"'],
    ['in eval', "eval 'git push'"],
    ['in a here-document read by a shell', 'bash <<EOF\ngit push\nEOF'],
    ['after a commit message here-document', "git commit -m \"$(cat <<'EOF'\nFix: don't push yet\nEOF\n)\" && git push"],
    ['with an unclosed quote', 'git push "origin'],
    ['with a subcommand from a substitution', 'git $(echo push)'],
    ['with a subcommand from a variable', 'sub=push; git $sub'],
    ['with a command name from a variable', 'g=git; $g push'],
    ['with a command name from a substitution', '$(which git) push'],
    ['after sudo with a command name from a variable', 'g=git; sudo $g push'],
    ['after sudo with options and a command name from a variable', 'g=git; sudo -u root -E $g push'],
    ['after sudo with combined options and a command name from a variable', 'g=git; sudo -Eu root $g push'],
    ['after timeout with a duration and a command name from a variable', 'g=git; timeout 600 $g push'],
    ['after timeout with options, a duration and a command name from a variable', 'g=git; timeout -k 5s --signal=INT 10m $g push'],
    ['after nohup', 'nohup git push'],
    ['after nohup with a command name from a variable', 'g=git; nohup $g push'],
    ['after xargs with a command name from a variable', 'g=git; echo origin | xargs -n1 $g push'],
    ['after nice with a command name from a variable', 'g=git; nice $g push'],
    ['after nice with an adjustment and a command name from a variable', 'g=git; nice -n 10 $g push'],
    ['after doas with a command name from a variable', 'g=git; doas $g push'],
    ['after doas with a user and a command name from a variable', 'g=git; doas -u root $g push'],
    ['after exec with a command name from a variable', 'g=git; exec $g push'],
    ['after stdbuf with an attached mode and a command name from a variable', 'g=git; stdbuf -oL $g push'],
    ['after setsid with a command name from a variable', 'g=git; setsid $g push'],
    ['in sh -c with a script from a variable', 'CMD=\'git push\'; sh -c "$CMD"'],
    ['after env -S', "env -S 'git push'"],
    ['after env -S with the string attached', 'env -S"git push"'],
    ['after env -vS', "env -vS 'git push'"],
    ['after env --split-string=', "env --split-string='git push'"],
    ['after env --split-string with a separate value', "env --split-string 'git push'"],
    ['after env -S with an assignment in the string', "env -S 'GIT_TRACE=1 git push'"],
    ['after env -S with an option in the string', "env -S '-i git push'"],
    ['after env -S inside env -S', `env -S '-S "git push"'`],
    ['after env -S with a script from a variable', 'CMD=\'git push\'; env -S "$CMD"'],
    ['after sudo and env -S with a command name from a variable', 'g=git; sudo env -S "$g push"'],
    ['after env -S with \\_ as the separator', String.raw`env -S 'git\_push'`],
    ['after env -S with \\_ separators inside double quotes of the shell', String.raw`env -S "git\_push\_--no-verify"`],
    ['after env -S with an escaped single quote in a single-quoted string', String.raw`env -S "A='\'' git push"`],
    ['after env -S with \\c ending the string', String.raw`env -S 'git push\c ignored'`],
    ['after env -S with \\c right after a separator', String.raw`env -S 'git\_push\_\c'`],
    ['after env -S with a quoted command word', `env -S "'git' \\"push\\""`],
    ['after env -S with an escape that is not modelled', String.raw`env -S 'git\ push'`],
    ['after env -S with an unknown escape between words', String.raw`env -S 'git \x push'`],
    ['after env -S with an unmodelled escape in single quotes', String.raw`env -S "git 'a\nb' push"`],
    ['after env -S with a variable substitution', "G=git; env -S '${G} push'"],
    ['after env -S with a variable substitution as the whole string', "S='git push'; env -S '${S}'"],
    ['after env -S with an escaped dollar sign', String.raw`env -S 'git push \$X'`],
    ['after sudo -E', 'sudo -E git push'],
    ['after env -i with an assignment', 'env -i PATH=/bin git push'],
    ['after sudo -u', 'sudo -u x git push'],
  ];
  for (const [name, command] of forms) {
    test(`runs the tests for a push ${name}`, (context) => {
      const fx = fixture(context);
      const result = runHook(fx, bash(command, fx.main), { exit: 0 });
      // The push is recognised: the test command ran once from the checkout root.
      assert.deepEqual(stubRuns(fx), [`cwd=${fx.main} args=0 deps=false`], `command: ${JSON.stringify(command)}`);
      // Exit 0 allows it.
      expectAllow(result);
    });
  }
});

// Adds two worktrees of the fixture repository: `outside` next to the main
// checkout and `inside` under .claude/worktrees/ of the main checkout.
function withWorktrees(fx) {
  const outside = join(fx.root, 'wt-outside');
  const inside = join(fx.main, '.claude/worktrees/wt');
  git(fx.main, 'worktree', 'add', '-q', '-b', 'outside', outside);
  git(fx.main, 'worktree', 'add', '-q', '-b', 'inside', inside);
  return { ...fx, outside, inside };
}

describe('AC-10: the tests run in the checkout of git -C, else the last cd, else cwd', () => {
  const cases = [
    ['git -C with an absolute path', (f) => [`git -C ${f.outside} push`, f.main], 'outside'],
    ['git -C with a path relative to cwd', (f) => ['git -C .claude/worktrees/wt push', f.main], 'inside'],
    ['git -C after a cd', (f) => [`cd ${f.outside} && git -C ${f.inside} push`, f.main], 'inside'],
    ['git -C relative to an earlier cd', (f) => ['cd .claude/worktrees && git -C wt push', f.main], 'inside'],
    ['repeated git -C options', (f) => [`git -C ${f.main} -C .claude/worktrees/wt push`, f.outside], 'inside'],
    ['a cd before the push', (f) => [`cd ${f.outside} && git push`, f.main], 'outside'],
    ['the last of several cd', (f) => [`cd ${f.outside} && npm test && cd ${f.inside}; git push`, f.main], 'inside'],
    ['relative cd steps', (f) => ['cd .claude && cd worktrees/wt && git push', f.main], 'inside'],
    ['cd with options', (f) => [`cd -P -- ${f.outside} && git push`, f.main], 'outside'],
    ['pushd', (f) => [`pushd ${f.outside} && git push`, f.main], 'outside'],
    ['a cd inside sh -c', (f) => [`sh -c 'cd ${f.outside} && git push'`, f.main], 'outside'],
    ['a subdirectory of cwd', (f) => ['git push', join(f.main, 'scripts')], 'main'],
    ['cwd in a worktree', (f) => ['git push', f.outside], 'outside'],
    ['a cd after the push', (f) => [`git push && cd ${f.outside}`, f.main], 'main'],
    ['a cd in a subshell', (f) => [`(cd ${f.outside}) && git push`, f.main], 'main'],
    ['a cd in a pipeline', (f) => [`cd ${f.outside} | cat; git push`, f.main], 'main'],
    ['a cd in an earlier sh -c', (f) => [`sh -c 'cd ${f.outside}'; git push`, f.main], 'main'],
    ['a cd in a { } group', (f) => [`{ cd ${f.outside}; git push; }`, f.main], 'outside'],
    ['a cd in an if condition', (f) => [`if cd ${f.outside}; then git push; fi`, f.main], 'outside'],
    ['a cd after !', (f) => [`! cd ${f.outside} || git push`, f.main], 'outside'],
    ['env -C with an absolute path', (f) => [`env -C ${f.outside} git push`, f.main], 'outside'],
    ['env -C with a path relative to cwd', (f) => ['env -C .claude/worktrees/wt git push', f.main], 'inside'],
    ['env -C with a path relative to an earlier cd', (f) => ['cd .claude && env -C worktrees/wt git push', f.main], 'inside'],
    ['env -C with the path attached', (f) => [`env -C${f.outside} git push`, f.main], 'outside'],
    ['env -C inside an option cluster', (f) => [`env -iC ${f.outside} git push`, f.main], 'outside'],
    ['env -C after other options and assignments', (f) => [`env -u FOO -C ${f.outside} GIT_TRACE=1 git push`, f.main], 'outside'],
    ['env --chdir=', (f) => [`env --chdir=${f.outside} git push`, f.main], 'outside'],
    ['env --chdir with a separate value', (f) => [`env --chdir ${f.outside} git push`, f.main], 'outside'],
    ['env --chdir written as a shorter unique prefix', (f) => [`env --chd=${f.outside} git push`, f.main], 'outside'],
    ['sudo -D', (f) => [`sudo -D ${f.outside} git push`, f.main], 'outside'],
    ['sudo -D with a relative path', (f) => ['sudo -D .claude/worktrees/wt git push', f.main], 'inside'],
    ['sudo -D after other options', (f) => [`sudo -E -u root -D ${f.outside} git push`, f.main], 'outside'],
    ['sudo -D with the path attached', (f) => [`sudo -D${f.outside} git push`, f.main], 'outside'],
    ['sudo --chdir with a separate value', (f) => [`sudo --chdir ${f.outside} git push`, f.main], 'outside'],
    ['sudo --chdir=', (f) => [`sudo --chdir=${f.outside} git push`, f.main], 'outside'],
    ['a wrapper chdir inside a wrapper chdir', (f) => [`sudo -D ${f.root} env -C wt-outside git push`, f.main], 'outside'],
    ['a relative wrapper chdir after an absolute one', (f) => [`sudo -D ${f.outside} env -C ../main git push`, f.main], 'main'],
    ['a wrapper chdir combined with git -C', (f) => [`env -C ${f.outside} git -C ../main push`, f.main], 'main'],
    ['a wrapper chdir before sh -c', (f) => [`env -C ${f.outside} sh -c 'git push'`, f.main], 'outside'],
    ['a wrapper chdir after a cd', (f) => [`cd ${f.root} && env -C wt-outside git push`, f.main], 'outside'],
    ['a wrapper chdir that a later push does not inherit', (f) => [`env -C ${f.outside} true; git push`, f.main], 'main'],
    ['sudo -C, which is not a directory', (f) => ['sudo -C 3 git push', f.outside], 'outside'],
    ['an env option that only looks like a directory', (f) => [`env -u ${f.outside} git push`, f.main], 'main'],
    ['env -S in the checkout of cwd', (f) => ["env -S 'git push'", f.outside], 'outside'],
    ['env -C before env -S', (f) => [`env -C ${f.outside} -S 'git push'`, f.main], 'outside'],
    ['env -C inside the env -S string', (f) => [`env -S '-C ${f.outside} git push'`, f.main], 'outside'],
    ['env --chdir= inside the env -S string', (f) => [`env -S "--chdir=${f.outside} git push"`, f.main], 'outside'],
    ['a relative env -C inside the env -S string', (f) => ["env -S '-C .claude/worktrees/wt git push'", f.main], 'inside'],
    ['env -C before and inside the env -S string: the last one is relative to the start directory', (f) => [`env -C ${f.main} -S '-C wt-outside git push'`, f.root], 'outside'],
    ['sudo -D before env -S', (f) => [`sudo -D ${f.outside} env -S 'git push'`, f.main], 'outside'],
    ['git -C inside the env -S string', (f) => [`env -S 'git -C ${f.outside} push'`, f.main], 'outside'],
    ['env -C before sh -c inside the env -S string', (f) => [`env -C ${f.outside} -S "sh -c 'git push'"`, f.main], 'outside'],
    ['env --split-string= after env --chdir=', (f) => [`env --chdir=${f.outside} --split-string='git push'`, f.main], 'outside'],
    ['env -vS after env -C', (f) => [`env -C ${f.outside} -vS 'git push'`, f.main], 'outside'],
    ['an unresolvable env -S script after env -C', (f) => [`CMD='git push'; env -C ${f.outside} -S "$CMD"`, f.main], 'outside'],
    ['env -S with \\_ separators around git -C', (f) => [String.raw`env -S 'git\_-C\_${f.outside}\_push'`, f.main], 'outside'],
    ['env -S with \\_ separators around env -C', (f) => [String.raw`env -S '-C\_${f.outside}\_git\_push'`, f.main], 'outside'],
    ['env -S with a quoted directory', (f) => [`env -S "-C '${f.outside}' git push"`, f.main], 'outside'],
    ['repeated env -C: the last one wins', (f) => [`env -C ${f.inside} -C ${f.outside} git push`, f.main], 'outside'],
    ['repeated env -C: the last one is not relative to the first', (f) => [`env -C main -C wt-outside git push`, f.root], 'outside'],
    ['repeated env -C and --chdir=', (f) => [`env --chdir=${f.inside} -C ${f.outside} git push`, f.main], 'outside'],
    ['env -C before and inside env -S: the last one wins', (f) => [`env -C ${f.inside} -S '-C ${f.outside} git push'`, f.main], 'outside'],
    ['repeated sudo -D: the last one wins', (f) => [`sudo -D ${f.inside} -D ${f.outside} git push`, f.main], 'outside'],
    ['repeated sudo -D: the last one is not relative to the first', (f) => [`sudo -D main --chdir wt-outside git push`, f.root], 'outside'],
    ['nested wrappers each with repeated chdir', (f) => [`sudo -D ${f.main} -D ${f.root} env -C x -C wt-outside git push`, f.main], 'outside'],
    ['env -P before env -C', (f) => [`env -P /usr/bin:/bin -C ${f.outside} git push`, f.main], 'outside'],
    ['env -a before env -C', (f) => [`env -a name -C ${f.outside} git push`, f.main], 'outside'],
    ['env --argv0 before env -C', (f) => [`env --argv0 name -C ${f.outside} git push`, f.main], 'outside'],
    ['env - before env -C', (f) => [`env - -C ${f.outside} git push`, f.main], 'outside'],
    ['env -0 -i -v before env -C', (f) => [`env -0 -iv -C ${f.outside} git push`, f.main], 'outside'],
    ['env --ignore-environment and --unset= before env -C', (f) => [`env --ignore-environment --unset=X -C ${f.outside} git push`, f.main], 'outside'],
    ['env --ignore-env, an unambiguous prefix', (f) => [`env --ignore-env -C ${f.outside} git push`, f.main], 'outside'],
    ['env --block-signal= before env -C', (f) => [`env --block-signal=INT -C ${f.outside} git push`, f.main], 'outside'],
    ['sudo -a before sudo -D', (f) => [`sudo -a bsdauth -D ${f.outside} git push`, f.main], 'outside'],
    ['sudo -c before sudo -D', (f) => [`sudo -c class -D ${f.outside} git push`, f.main], 'outside'],
    ['sudo --auth-type before sudo -D', (f) => [`sudo --auth-type bsdauth -D ${f.outside} git push`, f.main], 'outside'],
    ['sudo --login-class before sudo --chdir=', (f) => [`sudo --login-class c --chdir=${f.outside} git push`, f.main], 'outside'],
    ['sudo -g -p -T -U -R -r -t before sudo -D', (f) => [`sudo -g g -p p -T 5 -U u -R / -r r -t t -D ${f.outside} git push`, f.main], 'outside'],
    ['sudo -ABbEeHiKklNnPSsVv flags before sudo -D', (f) => [`sudo -AbEHnPS -D ${f.outside} git push`, f.main], 'outside'],
    ['sudo --preserve-env= before sudo -D', (f) => [`sudo --preserve-env=PATH --non-interactive -D ${f.outside} git push`, f.main], 'outside'],
    ['sudo -E', (f) => ['sudo -E git push', f.outside], 'outside'],
    ['sudo -u', (f) => ['sudo -u x git push', f.outside], 'outside'],
    ['sudo -n -H -k --', (f) => ['sudo -n -H -k -- git push', f.outside], 'outside'],
    ['sudo --preserve-env', (f) => ['sudo --preserve-env git push', f.outside], 'outside'],
    ['env -i with an assignment', (f) => ['env -i PATH=/bin git push', f.outside], 'outside'],
    ['env --ignore-environment', (f) => ['env --ignore-environment git push', f.outside], 'outside'],
    ['env -u', (f) => ['env -u X git push', f.outside], 'outside'],
  ];
  for (const [name, build, expected] of cases) {
    test(`uses ${name}`, (context) => {
      const fx = withWorktrees(fixture(context));
      const [command, cwd] = build(fx);
      expectAllow(runHook(fx, bash(command, cwd)));
      // The test command ran from the root of the chosen checkout.
      assert.deepEqual(stubRuns(fx), [`cwd=${fx[expected]} args=0 deps=false`], `command: ${command}`);
    });
  }

  test('a command with a wrapper chdir and a plain push runs the tests in each checkout', (context) => {
    const fx = withWorktrees(fixture(context));
    expectAllow(runHook(fx, bash(`env -C ${fx.outside} git push && git push`, fx.main)));
    // Each checkout's test command ran once.
    assert.deepEqual(stubRuns(fx), [`cwd=${fx.outside} args=0 deps=false`, `cwd=${fx.main} args=0 deps=false`]);
  });

  test('a command with pushes from two checkouts runs the tests in each', (context) => {
    const fx = withWorktrees(fixture(context));
    expectAllow(runHook(fx, bash(`git push && git -C ${fx.outside} push`, fx.main)));
    // Each checkout's test command ran once.
    assert.deepEqual(stubRuns(fx), [`cwd=${fx.main} args=0 deps=false`, `cwd=${fx.outside} args=0 deps=false`]);
  });
});

describe('AC-11: a push from outside this repository blocks without tests', () => {
  // A separate repository next to the fixture and one nested inside the main checkout.
  function withOtherRepositories(fx) {
    const other = join(fx.root, 'other');
    const nested = join(fx.main, 'vendor/nested');
    git(fx.root, 'init', '-q', other);
    mkdirSync(join(fx.main, 'vendor'), { recursive: true });
    git(fx.root, 'init', '-q', nested);
    return { ...fx, other, nested };
  }

  const cases = [
    ['a cd into another repository', (f) => [`cd ${f.other} && git push`, f.main], (f) => f.other],
    ['git -C another repository', (f) => [`git -C ${f.other} push`, f.main], (f) => f.other],
    ['cwd in another repository', (f) => ['git push', f.other], (f) => f.other],
    ['cwd outside any repository', (f) => ['git push', f.root], (f) => f.root],
    ['a repository nested in the checkout', (f) => ['cd vendor/nested && git push', f.main], (f) => f.nested],
    ['a directory that does not exist', (f) => ['git -C missing push', f.main], (f) => join(f.main, 'missing')],
    ['--git-dir of another repository', (f) => [`git --git-dir=${f.other}/.git push`, f.main], (f) => `${f.other}/.git`],
    ['--work-tree of another repository', (f) => [`git --work-tree ${f.other} push`, f.main], (f) => f.other],
    ['GIT_DIR of another repository', (f) => [`GIT_DIR=${f.other}/.git git push`, f.main], (f) => `${f.other}/.git`],
    ['an exported GIT_DIR of another repository', (f) => [`export GIT_DIR=${f.other}/.git; git push`, f.main], (f) => `${f.other}/.git`],
    ['an exported GIT_WORK_TREE of another repository', (f) => [`export GIT_WORK_TREE=${f.other} && git push`, f.main], (f) => f.other],
    ['a plain GIT_DIR assignment before the push', (f) => [`GIT_DIR=${f.other}/.git\ngit push`, f.main], (f) => `${f.other}/.git`],
    ['a declare -x GIT_DIR of another repository', (f) => [`declare -x GIT_DIR=${f.other}/.git; git push`, f.main], (f) => `${f.other}/.git`],
    ['an exported GIT_DIR inside sh -c', (f) => [`export GIT_DIR=${f.other}/.git; sh -c 'git push'`, f.main], (f) => `${f.other}/.git`],
    ['a home folder path', (f) => ['cd ~/project && git push', f.main], () => '~/project'],
    ['a variable', (f) => ['cd "$PROJECT" && git push', f.main], () => '$PROJECT'],
    ['a command substitution', (f) => ['git -C "$(pwd)" push', f.main], () => '$(...)'],
    ['backticks', (f) => ['cd `pwd` && git push', f.main], () => '$(...)'],
    ['a glob', (f) => ['cd ma* && git push', f.root], () => 'ma*'],
    ['cd with no directory', (f) => ['cd && git push', f.main], () => '~'],
    ['cd -', (f) => ['cd - && git push', f.main], () => '-'],
    ['a relative cd after a variable cd', (f) => ['cd $HOME && cd main && git push', f.main], () => 'main'],
    ['env -C into another repository', (f) => [`env -C ${f.other} git push`, f.main], (f) => f.other],
    ['env -C with the path attached', (f) => [`env -C${f.other} git push`, f.main], (f) => f.other],
    ['env --chdir= into another repository', (f) => [`env --chdir=${f.other} git push`, f.main], (f) => f.other],
    ['env --chdir into another repository', (f) => [`env --chdir ${f.other} git push`, f.main], (f) => f.other],
    ['sudo -D into another repository', (f) => [`sudo -D ${f.other} git push`, f.main], (f) => f.other],
    ['sudo --chdir into another repository', (f) => [`sudo --chdir ${f.other} git push`, f.main], (f) => f.other],
    ['sudo --chdir= into another repository', (f) => [`sudo --chdir=${f.other} git push`, f.main], (f) => f.other],
    ['a wrapper chdir to a relative path outside the checkouts', (f) => ['env -C ../other git push', f.main], (f) => f.other],
    ['a wrapper chdir into a repository nested in the checkout', (f) => ['env -C vendor/nested git push', f.main], (f) => f.nested],
    ['a wrapper chdir to a directory that does not exist', (f) => ['env -C missing git push', f.main], (f) => join(f.main, 'missing')],
    ['a wrapper chdir inside another wrapper', (f) => [`sudo -D ${f.root} env -C other git push`, f.main], (f) => f.other],
    ['a wrapper chdir before sh -c', (f) => [`env -C ${f.other} sh -c 'git push'`, f.main], (f) => f.other],
    ['a wrapper chdir after a cd into another repository', (f) => [`cd ${f.root} && env -C other git push`, f.main], (f) => f.other],
    ['a variable as the env -C value', (f) => ['env -C "$X" git push', f.main], () => '$X'],
    ['a home folder as the env --chdir value', (f) => ['env --chdir=~/project git push', f.main], () => '~/project'],
    ['a command substitution as the sudo -D value', (f) => ['sudo -D "$(pwd)" git push', f.main], () => '$(...)'],
    ['a glob as the sudo --chdir value', (f) => ['sudo --chdir ma* git push', f.root], () => 'ma*'],
    ['an empty env -C value', (f) => ["env -C '' git push", f.main], () => '""'],
    ['an empty env --chdir= value', (f) => ['env --chdir= git push', f.main], () => '""'],
    ['a relative wrapper chdir after a variable one', (f) => ['sudo -D "$X" env -C main git push', f.main], () => 'main'],
    ['an unresolvable wrapper chdir with git -C', (f) => ['env -C "$X" git -C . push', f.main], () => '.'],
    ['env -S in another repository', (f) => ["env -S 'git push'", f.other], (f) => f.other],
    ['env -C before env -S into another repository', (f) => [`env -C ${f.other} -S 'git push'`, f.main], (f) => f.other],
    ['env -C inside the env -S string into another repository', (f) => [`env -S '-C ${f.other} git push'`, f.main], (f) => f.other],
    ['env --chdir= inside the env -S string into another repository', (f) => [`env -S "--chdir=${f.other} git push"`, f.main], (f) => f.other],
    ['sudo -D before env -S into another repository', (f) => [`sudo -D ${f.other} env -S 'git push'`, f.main], (f) => f.other],
    ['git -C inside the env -S string into another repository', (f) => [`env -S 'git -C ${f.other} push'`, f.main], (f) => f.other],
    ['env -vS in another repository', (f) => [`env -C ${f.other} -vS 'git push'`, f.main], (f) => f.other],
    ['env --split-string= in another repository', (f) => [`env --split-string='-C ${f.other} git push'`, f.main], (f) => f.other],
    ['a variable as the env -C value inside the env -S string', (f) => ["env -S '-C ${D} git push'", f.main], () => '${D}'],
    ['a variable as the env -C value before the env -S string', (f) => ['env -C "$D" -S \'git push\'', f.main], () => '$D'],
    ['an unresolvable env -S script in another repository', (f) => [`CMD='git push'; env -C ${f.other} -S "$CMD"`, f.main], (f) => f.other],
    ['an unresolvable env -S script after an unresolvable env -C', (f) => ['CMD=\'git push\'; env -C "$D" -S "$CMD"', f.main], () => '$D'],
    ['env -S with \\_ separators in another repository', (f) => [String.raw`env -S '-C\_${f.other}\_git\_push'`, f.main], (f) => f.other],
    ['env -S with an escape that is not modelled, in another repository', (f) => [String.raw`env -C ${f.other} -S 'git\ push'`, f.main], (f) => f.other],
    ['env -S with a variable substitution, in another repository', (f) => [`env -C ${f.other} -S '$` + "{G} push'", f.main], (f) => f.other],
    ['env -S with an unresolvable directory between \\_ separators', (f) => [String.raw`env -S '-C\_${'${D}'}\_git\_push'`, f.main], () => '${D}'],
    ['repeated env -C: only the last one counts, from the start directory', (f) => ['env -C .claude -C worktrees/wt git push', f.main], (f) => join(f.main, 'worktrees/wt')],
    ['repeated env -C: the last one is another repository', (f) => [`env -C ${f.main} -C ${f.other} git push`, f.main], (f) => f.other],
    ['repeated sudo -D: the last one is another repository', (f) => [`sudo -D ${f.main} -D ${f.other} git push`, f.main], (f) => f.other],
    ['repeated env -C: a variable last', (f) => [`env -C ${f.main} -C "$D" git push`, f.main], () => '$D'],
    ['an unknown env short option', (f) => ['env -x git push', f.main], () => 'unknown option -x of env'],
    ['an unknown option in an env cluster', (f) => ['env -iZ git push', f.main], () => 'unknown option -iZ of env'],
    ['an unknown env long option', (f) => ['env --bogus git push', f.main], () => 'unknown option --bogus of env'],
    ['an unknown env long option with a value', (f) => ['env --bogus=1 git push', f.main], () => 'unknown option --bogus=1 of env'],
    ['an unknown sudo short option', (f) => ['sudo -z git push', f.main], () => 'unknown option -z of sudo'],
    ['an unknown sudo long option', (f) => ['sudo --bogus git push', f.main], () => 'unknown option --bogus of sudo'],
    ['an ambiguous sudo long option', (f) => ['sudo --ch git push', f.main], () => 'unknown option --ch of sudo'],
    ['an unknown option after a known chdir', (f) => [`env -C ${f.main} -x git push`, f.main], () => 'unknown option -x of env'],
    ['an unknown option between nested wrappers', (f) => [`sudo -D ${f.main} env -x git push`, f.main], () => 'unknown option -x of env'],
    ['an unknown option inside env -S', (f) => ["env -S '-x git push'", f.main], () => 'unknown option -x of env'],
  ];
  for (const [name, build, shown] of cases) {
    test(`blocks ${name}`, (context) => {
      const fx = withOtherRepositories(fixture(context));
      const [command, cwd] = build(fx);
      const result = runHook(fx, bash(command, cwd));
      // The push is refused with the directory that cannot be verified.
      expectBlock(result, `Cannot verify a push from ${shown(fx)}: not a checkout of this repository`);
      // The test command does not run.
      assert.deepEqual(stubRuns(fx), []);
    });
  }

  test('lists the checkouts of the repository that holds the gate, whatever GIT_DIR says', (context) => {
    const fx = withOtherRepositories(fixture(context));
    const result = runHook(fx, bash('git push', fx.main), { env: { GIT_DIR: join(fx.other, '.git') } });
    // The main checkout of the gate's repository is still a checkout of this repository.
    expectAllow(result);
    assert.deepEqual(stubRuns(fx), [`cwd=${fx.main} args=0 deps=false`]);
  });

  test('an export inside a subshell does not reach a later push', (context) => {
    const fx = withOtherRepositories(fixture(context));
    expectAllow(runHook(fx, bash(`(export GIT_DIR=${fx.other}/.git); git push`, fx.main)));
    // The export ended with the subshell, so the push is from the main checkout.
    assert.deepEqual(stubRuns(fx), [`cwd=${fx.main} args=0 deps=false`]);
  });

  test('allows --git-dir of the same checkout', (context) => {
    const fx = fixture(context);
    expectAllow(runHook(fx, bash('git --git-dir=.git push', fx.main)));
    // The test command ran from the checkout root.
    assert.deepEqual(stubRuns(fx), [`cwd=${fx.main} args=0 deps=false`]);
  });

  test('blocks a push when the gate itself is not in a git repository', (context) => {
    const fx = fixture(context);
    rmSync(join(fx.main, '.git'), { recursive: true, force: true });
    // The checkouts of this repository cannot be listed, so the gate fails closed.
    expectBlock(runHook(fx, bash('git push', fx.main)), BAD_INPUT);
    assert.deepEqual(stubRuns(fx), []);
  });
});

describe('AC-12: only the fixed test command runs', () => {
  test('no part of the Bash command is passed, evaluated or run', (context) => {
    const fx = fixture(context);
    const marks = ['m1', 'm2', 'm3', 'm4'].map((name) => join(fx.root, name));
    const command = [
      `git push origin "$(touch ${marks[0]})"`,
      `touch ${marks[1]}`,
      `git push --receive-pack='touch ${marks[2]}' origin \`touch ${marks[3]}\``,
    ].join(' ; ');
    expectAllow(runHook(fx, bash(command, fx.main)));
    // The test command ran once, with no arguments.
    assert.deepEqual(stubRuns(fx), [`cwd=${fx.main} args=0 deps=false`]);
    // Nothing from the command ran.
    assert.deepEqual(marks.filter((mark) => existsSync(mark)), []);
  });
});

describe('AC-13: a reason holds only summary parts, at most 20 lines, and no secrets', () => {
  const SECRET = 'sk-test-0123456789abcdef';
  const table = (rows) => `| Check | Result | Time | Note |\n| --- | --- | --- | --- |\n${rows.join('\n')}\n`;

  test('many failed checks fit in 20 lines', (context) => {
    const fx = fixture(context);
    const rows = Array.from({ length: 30 }, (_, n) => `| server: pnpm check${n} | FAIL | 1.0s | exit 1; log ${LOG_DIR}/c${n}.log |`);
    const result = runHook(fx, bash('git push', fx.main), { exit: 1, table: table(rows) });
    expectBlock(result, 'scripts/verify.sh failed (exit 1)');
    // The reason is at most 20 lines and says how many checks it left out.
    const lines = result.stderr.trimEnd().split('\n');
    assert.ok(lines.length <= 20, `expected at most 20 lines, got ${lines.length}`);
    assert.ok(result.stderr.includes('- and 13 more'), result.stderr);
  });

  test('many install commands fit in 20 lines', (context) => {
    const fx = fixture(context);
    const rows = Array.from({ length: 30 }, (_, n) => `| p${n}: npm test | SETUP | 0.0s | p${n}/node_modules is missing; run \`cd p${n} && npm ci\` |`);
    const result = runHook(fx, bash('git push', fx.main), { exit: 3, table: table(rows) });
    // The reason is at most 20 lines.
    assert.ok(result.stderr.trimEnd().split('\n').length <= 20, result.stderr);
  });

  test('environment values and check output stay out of the reason', (context) => {
    const fx = fixture(context);
    const log = join(fx.root, 'check.log');
    writeFileSync(log, `LOG CONTENT ${SECRET}\n`);
    const output = [
      `token in an excerpt: ${SECRET}`,
      table([
        `| server: pnpm test | PASS | 1.0s | ${SECRET} |`,
        `| server: pnpm lint ${SECRET} | FAIL | 1.0s | exit 1; log ${log} |`,
        `| server: pnpm typecheck | FAIL | 1.0s | exit 1; ${SECRET}; log ${log} |`,
        `| server: pnpm build | FAIL | 1.0s | exit 1; log /tmp/${SECRET} x.log |`,
      ]),
    ].join('\n');
    const result = runHook(fx, bash('git push', fx.main), { exit: 1, table: output, env: { DEVDIGEST_API_TOKEN: SECRET } });
    expectBlock(result, 'scripts/verify.sh failed (exit 1)');
    // No environment value and no log content reaches the reason.
    assert.ok(!result.stderr.includes(SECRET), result.stderr);
    assert.ok(!result.stderr.includes('LOG CONTENT'), result.stderr);
  });

  test('a directory with control characters is shown on one line', (context) => {
    const fx = fixture(context);
    const result = runHook(fx, bash(`cd "$X\u001b[2J${'a'.repeat(400)}\r" && git push`, fx.main));
    expectBlock(result, 'Cannot verify a push from $X?[2J');
    // The reason is one line with no control characters.
    assert.equal(result.stderr.trimEnd().split('\n').length, 1, result.stderr);
    assert.ok(!/[\u0000-\u0009\u000b-\u001f]/.test(result.stderr), JSON.stringify(result.stderr));
  });
});

// True while a process with this id exists and is not a zombie.
function alive(pid) {
  const result = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' });
  return result.status === 0 && !result.stdout.trim().startsWith('Z');
}

describe('AC-6: a test command that runs too long is stopped and blocks', () => {
  test('the limit is 8 minutes', () => {
    // The gate stops the test command after 8 minutes.
    assert.equal(core.LIMIT_MS, 8 * 60 * 1000);
  });

  test('stops the test command and its child processes at the limit', async (context) => {
    const fx = fixture(context);
    const pids = join(fx.root, 'pids');
    writeFileSync(join(fx.main, 'scripts/verify.sh'), `#!/bin/sh\nsleep 20 &\necho $! > ${pids}\nsleep 20\n`);
    const started = Date.now();
    const result = await core.runVerify(fx.main, { limitMs: 1000 });
    // The run ends at the limit, not when the test command would finish.
    assert.ok(Date.now() - started < 3000, `took ${Date.now() - started} ms`);
    assert.equal(result.timedOut, true);
    // The child process of the test command is stopped too.
    const child = Number(readFileSync(pids, 'utf8'));
    const deadline = Date.now() + 5000;
    while (alive(child) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    assert.equal(alive(child), false, `process ${child} still runs`);
    // The push is blocked with the time limit reason.
    assert.deepEqual(core.decide(result), { allow: false, reason: 'push test gate: Tests did not finish within 8 minutes.' });
  });
});

describe('AC-6: the checkouts of one command share the 8-minute budget', () => {
  // A test command per checkout that records its start and then sleeps or exits.
  function script(root, log, body) {
    writeFileSync(join(root, 'scripts/verify.sh'), `#!/bin/sh\necho "$(basename "$(pwd)")" >> ${log}\n${body}\n`);
    chmodSync(join(root, 'scripts/verify.sh'), 0o755);
  }
  const started = (log) => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []);

  test('a second checkout gets only the time the first one left', async (context) => {
    const fx = withWorktrees(fixture(context));
    const log = join(fx.root, 'starts');
    script(fx.main, log, 'sleep 1');
    script(fx.outside, log, 'sleep 20');
    const begin = Date.now();
    const decision = await core.verifyRoots([fx.main, fx.outside], { limitMs: 4000 });
    // The whole command ends at the shared limit, not one limit per checkout.
    // The bound leaves room for process start and the close grace on a busy machine.
    assert.ok(Date.now() - begin < 7000, `took ${Date.now() - begin} ms`);
    assert.deepEqual(decision, { allow: false, reason: 'push test gate: Tests did not finish within 8 minutes.' });
    // Both ran: the second one was cut off.
    assert.deepEqual(started(log), ['main', 'wt-outside']);
  });

  test('a first checkout cut off at the limit blocks, and the next one is not started', async (context) => {
    const fx = withWorktrees(fixture(context));
    const log = join(fx.root, 'starts');
    script(fx.main, log, 'sleep 20');
    script(fx.outside, log, 'exit 0');
    const decision = await core.verifyRoots([fx.main, fx.outside], { limitMs: 700 });
    // The first run is cut off at the limit and the second does not start.
    assert.deepEqual(decision, { allow: false, reason: 'push test gate: Tests did not finish within 8 minutes.' });
    assert.deepEqual(started(log), ['main']);
  });

  test('each checkout is given the time that is left, and none starts when no time is left', async () => {
    let clock = 0;
    const given = [];
    const spend = [600, 400, 0];
    const run = async (root, { limitMs }) => {
      given.push([root, limitMs]);
      clock += spend.shift();
      return { code: 0, signal: null, output: '' };
    };
    const decision = await core.verifyRoots(['a', 'b', 'c'], { limitMs: 1000, run, now: () => clock });
    // The second checkout got what the first left; the third did not start, and the push is blocked.
    assert.deepEqual(given, [['a', 1000], ['b', 400]]);
    assert.deepEqual(decision, { allow: false, reason: 'push test gate: Tests did not finish within 8 minutes.' });
  });

  test('a clock that jumps back gives no checkout more than the whole budget', async () => {
    let clock = 0;
    const given = [];
    const run = async (root, { limitMs }) => {
      given.push([root, limitMs]);
      clock -= 5000;
      return { code: 0, signal: null, output: '' };
    };
    await core.verifyRoots(['a', 'b'], { limitMs: 1000, run, now: () => clock });
    assert.deepEqual(given, [['a', 1000], ['b', 1000]]);
  });

  test('allows when every checkout passes within the budget, in order', async (context) => {
    const fx = withWorktrees(fixture(context));
    const log = join(fx.root, 'starts');
    script(fx.main, log, 'exit 0');
    script(fx.outside, log, 'exit 0');
    assert.deepEqual(await core.verifyRoots([fx.main, fx.outside], { limitMs: 5000 }), { allow: true });
    assert.deepEqual(started(log), ['main', 'wt-outside']);
  });

  test('stops at the first checkout that fails', async (context) => {
    const fx = withWorktrees(fixture(context));
    const log = join(fx.root, 'starts');
    script(fx.main, log, 'exit 7');
    script(fx.outside, log, 'exit 0');
    const decision = await core.verifyRoots([fx.main, fx.outside], { limitMs: 5000 });
    assert.deepEqual(decision, { allow: false, reason: 'push test gate: scripts/verify.sh exited with code 7.' });
    assert.deepEqual(started(log), ['main']);
  });

  test('the default budget is the 8-minute limit, below the hook timeout of the settings', () => {
    const settings = JSON.parse(readFileSync(fileURLToPath(new URL('../settings.json', import.meta.url)), 'utf8'));
    const gate = settings.hooks.PreToolUse.filter((entry) => entry.matcher === 'Bash').flatMap((entry) => entry.hooks).find((hook) => hook.command === HOOK_COMMAND);
    // All checkouts together stay within 8 minutes plus the 2 s close grace, far below the hook timeout.
    assert.ok(core.LIMIT_MS + 5000 < gate.timeout * 1000);
  });
});

describe('AC-18: the agent hook and the pre-push mode give the same decision and reason', () => {
  // What git writes to a pre-push hook's stdin.
  const REFS = 'refs/heads/main 1111111111111111111111111111111111111111 refs/heads/main 2222222222222222222222222222222222222222\n';
  const results = [
    ['exit 0', { exit: 0 }],
    ['exit 1 with failed checks', { exit: 1, table: FAILED_OUTPUT }],
    ['exit 3 with install commands', { exit: 3, table: SETUP_OUTPUT }],
    ['exit 2', { exit: 2 }],
    ['a signal', { signal: 'TERM' }],
  ];
  for (const [name, options] of results) {
    test(`same outcome for ${name}`, (context) => {
      const fx = fixture(context);
      const agent = runHook(fx, bash('git push', fx.main), options);
      const prePush = runHook(fx, REFS, { ...options, args: ['--pre-push'], cwd: fx.main });
      // Both modes ran the same test command from the same root.
      assert.deepEqual(stubRuns(fx), [`cwd=${fx.main} args=0 deps=false`, `cwd=${fx.main} args=0 deps=false`]);
      // Both modes allow or block alike, with the same reason.
      assert.deepEqual({ status: prePush.status, stderr: prePush.stderr }, { status: agent.status, stderr: agent.stderr });
    });
  }

  test('the pre-push mode refuses a folder outside this repository', (context) => {
    const fx = fixture(context);
    const result = runHook(fx, REFS, { args: ['--pre-push'], cwd: fx.root });
    // A push from a folder that is not a checkout of this repository is refused without tests.
    expectBlock(result, `Cannot verify a push from ${fx.root}: not a checkout of this repository`);
    assert.deepEqual(stubRuns(fx), []);
  });

  test('the pre-push mode runs from the root when started in a subdirectory', (context) => {
    const fx = fixture(context);
    expectAllow(runHook(fx, REFS, { args: ['--pre-push'], cwd: join(fx.main, 'scripts') }));
    // The test command ran from the checkout root.
    assert.deepEqual(stubRuns(fx), [`cwd=${fx.main} args=0 deps=false`]);
  });
});

describe('AC-8: a command without a git push runs without tests', () => {
  const commands = [
    'git status',
    'ls -la',
    'git commit -m "describe git push in docs"',
    "echo 'git push'",
    'echo "git push" && git log',
    'git pushx',
    'git log --grep push',
    'gh pr create --fill',
    'npm run push',
    '# git push',
    'git status # then git push',
    "git commit -m \"$(cat <<'EOF'\nAdd the git push gate; don't skip it\nEOF\n)\"",
    'cat <<EOF > notes.md\ngit push\nEOF',
    "cat <<-'EOF'\n\tgit push\n\tEOF\ngit status",
    'git -C push status',
    'git config alias.p push',
    'git $(echo status)',
    'g=git; $g status',
    'sh -c "$CMD"',
    'git commit -m "$MSG"',
    'sudo ls',
    'g=git; sudo $g status',
    'g=git; timeout 600 $g status',
    'nohup ls',
    'echo a | xargs echo',
    'nice ls',
    'g=git; doas $g status',
    "env -S 'node x.js'",
    "env -vS 'ls -la'",
    "env --split-string='true'",
    'env -S"echo hi"',
    'env -C /tmp -S "ls"',
    'env -S "$X"',
    String.raw`env -S 'git\tpush'`,
    String.raw`env -S '"git\_push"'`,
    String.raw`env -S 'node a\tb.js'`,
    String.raw`env -S 'echo \x'`,
    String.raw`env -S 'ls\_-la\cignored'`,
    'sudo -E ls',
    'env -i PATH=/bin npm test',
    'sudo -u x ls',
    'env -x ls',
    'sudo -z echo hi',
    'env --bogus true',
    'env -P /usr/bin ls',
    'env -C /tmp -C /usr ls',
  ];
  for (const command of commands) {
    test(`allows ${JSON.stringify(command)}`, (context) => {
      const fx = fixture(context);
      // A command with no git push invocation runs.
      expectAllow(runHook(fx, bash(command, fx.main), { exit: 1 }));
      // The test command does not run.
      assert.deepEqual(stubRuns(fx), []);
    });
  }
});

test('the real hook script starts with a node shebang', () => {
  // The script runs as a node program.
  assert.ok(readFileSync(realScript, 'utf8').startsWith('#!/usr/bin/env node\n'));
});

// The fixture with the versioned pre-push hook committed, core.hooksPath set
// in the fixture repository's own configuration, and a bare `origin`.
function withPrePush(fx) {
  mkdirSync(join(fx.main, '.githooks'));
  copyFileSync(realPrePush, join(fx.main, '.githooks/pre-push'));
  chmodSync(join(fx.main, '.githooks/pre-push'), 0o755);
  git(fx.main, 'add', '-A');
  git(fx.main, 'commit', '-q', '-m', 'pre-push hook');
  git(fx.main, 'config', 'core.hooksPath', '.githooks');
  const remote = join(fx.root, 'remote.git');
  git(fx.root, 'init', '-q', '--bare', remote);
  git(fx.main, 'remote', 'add', 'origin', remote);
  return { ...fx, remote };
}

// Runs a real `git push` in `cwd`. Git variables of the caller are left out,
// so the push acts only on the fixture.
function gitPush(fx, cwd, args, { exit = 0, table, signal } = {}) {
  if (table !== undefined) writeFileSync(fx.table, table);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  const result = spawnSync('git', ['push', ...args], {
    cwd,
    encoding: 'utf8',
    timeout: HOOK_TIMEOUT_MS,
    env: {
      ...env,
      STUB_LOG: fx.log,
      STUB_EXIT: String(exit),
      STUB_TABLE: table === undefined ? '' : fx.table,
      STUB_SIGNAL: signal ?? '',
    },
  });
  assert.ifError(result.error);
  return result;
}

// The commit the remote holds for a branch, or null.
function remoteHead(fx, branch) {
  const result = spawnSync('git', ['--git-dir', fx.remote, 'rev-parse', '--verify', '-q', `refs/heads/${branch}`], { encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : null;
}

describe('AC-15: a terminal git push runs the gate and is aborted with the agent hook reason', () => {
  const results = [
    ['exit 1 with failed checks', { exit: 1, table: FAILED_OUTPUT }],
    ['exit 3 with install commands', { exit: 3, table: SETUP_OUTPUT }],
    ['exit 2', { exit: 2 }],
    ['a signal', { signal: 'TERM' }],
  ];
  for (const [name, options] of results) {
    test(`aborts the push on ${name}`, (context) => {
      const fx = withPrePush(fixture(context));
      const agent = runHook(fx, bash('git push', fx.main), options);
      const push = gitPush(fx, fx.main, ['origin', 'main'], options);
      // The push is aborted and the remote does not get the branch.
      assert.notEqual(push.status, 0, push.stderr);
      assert.equal(remoteHead(fx, 'main'), null);
      // The pre-push hook ran the same test command from the checkout root.
      assert.deepEqual(stubRuns(fx), [`cwd=${fx.main} args=0 deps=false`, `cwd=${fx.main} args=0 deps=false`]);
      // Git shows the same reason the agent hook gives.
      assert.ok(push.stderr.includes(agent.stderr), `push stderr should contain the agent reason:\n${agent.stderr}\n---\n${push.stderr}`);
    });
  }

  test('aborts the push when the test command cannot start', (context) => {
    const fx = withPrePush(fixture(context));
    rmSync(join(fx.main, 'scripts/verify.sh'));
    const push = gitPush(fx, fx.main, ['origin', 'main']);
    // The start error is named and the push is aborted.
    assert.notEqual(push.status, 0, push.stderr);
    assert.ok(push.stderr.includes('scripts/verify.sh could not start (ENOENT).'), push.stderr);
    assert.equal(remoteHead(fx, 'main'), null);
  });

  test('aborts the push when the gate cannot load (fail closed)', (context) => {
    const fx = withPrePush(fixture(context));
    rmSync(join(fx.main, '.claude/hooks/push-test-gate-core.mjs'));
    const push = gitPush(fx, fx.main, ['origin', 'main']);
    // The push is aborted without running the tests.
    assert.notEqual(push.status, 0, push.stderr);
    assert.equal(remoteHead(fx, 'main'), null);
    assert.deepEqual(stubRuns(fx), []);
  });
});

describe('AC-16: a terminal git push continues when the test command exits with 0', () => {
  test('pushes after one test run from the checkout root', (context) => {
    const fx = withPrePush(fixture(context));
    const push = gitPush(fx, fx.main, ['origin', 'main']);
    // The push continues and the remote gets the branch.
    assert.equal(push.status, 0, push.stderr);
    assert.equal(remoteHead(fx, 'main'), git(fx.main, 'rev-parse', 'HEAD').trim());
    // The test command ran once, from the checkout root, with no arguments.
    assert.deepEqual(stubRuns(fx), [`cwd=${fx.main} args=0 deps=false`]);
  });

  test('a push started in a subdirectory runs the tests from the checkout root', (context) => {
    const fx = withPrePush(fixture(context));
    const push = gitPush(fx, join(fx.main, 'scripts'), ['origin', 'main']);
    assert.equal(push.status, 0, push.stderr);
    // The test command ran from the checkout root.
    assert.deepEqual(stubRuns(fx), [`cwd=${fx.main} args=0 deps=false`]);
  });

  test('a push from a worktree runs the tests in that worktree', (context) => {
    const fx = withWorktrees(withPrePush(fixture(context)));
    const push = gitPush(fx, fx.outside, ['origin', 'outside']);
    // The hooks path of the shared configuration applies to the worktree too.
    assert.equal(push.status, 0, push.stderr);
    assert.equal(remoteHead(fx, 'outside'), git(fx.outside, 'rev-parse', 'HEAD').trim());
    // The test command ran from the worktree root.
    assert.deepEqual(stubRuns(fx), [`cwd=${fx.outside} args=0 deps=false`]);
  });
});

describe('AC-15: the tests of a terminal push run without git repository variables', () => {
  // Git exports GIT_DIR and similar variables to a hook. If they reached
  // scripts/verify.sh, a test that runs git in a temporary folder would act on
  // the pushing checkout instead.
  test('a push from a worktree or a subdirectory passes no GIT_DIR, GIT_PREFIX or similar to the tests', (context) => {
    const fx = withWorktrees(withPrePush(fixture(context)));
    const seen = join(fx.root, 'git-env');
    for (const checkout of [fx.main, fx.outside]) {
      writeFileSync(
        join(checkout, 'scripts/verify.sh'),
        STUB.replace('#!/bin/sh\n', `#!/bin/sh\nenv | grep -E '^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|PREFIX)=' >> ${seen}\n`),
      );
    }
    assert.equal(gitPush(fx, fx.outside, ['origin', 'outside']).status, 0);
    assert.equal(gitPush(fx, join(fx.main, 'scripts'), ['origin', 'main']).status, 0);
    assert.equal(stubRuns(fx).length, 2);
    // No git repository variable reached the test command.
    assert.equal(existsSync(seen) ? readFileSync(seen, 'utf8') : '', '');
  });
});

describe('AC-15: the tests of an agent push run without git repository variables', () => {
  test('GIT_DIR and GIT_WORK_TREE of the hook process do not reach the tests', (context) => {
    const fx = fixture(context);
    const seen = join(fx.root, 'git-env');
    writeFileSync(join(fx.main, 'scripts/verify.sh'), STUB.replace('#!/bin/sh\n', `#!/bin/sh\nenv | grep '^GIT_' >> ${seen}\n`));
    const result = runHook(fx, bash('git push', fx.main), {
      env: { GIT_DIR: join(fx.main, '.git'), GIT_WORK_TREE: fx.main, GIT_INDEX_FILE: join(fx.main, '.git/index') },
    });
    expectAllow(result);
    assert.equal(stubRuns(fx).length, 1);
    // No git repository variable reached the test command.
    assert.equal(existsSync(seen) ? readFileSync(seen, 'utf8') : '', '');
  });
});

describe('AC-14: the project settings register the gate for every Bash command', () => {
  test('a PreToolUse command hook on Bash runs the gate with a timeout above the 8-minute limit', () => {
    const settings = JSON.parse(readFileSync(fileURLToPath(new URL('../settings.json', import.meta.url)), 'utf8'));
    const hooks = (settings.hooks?.PreToolUse ?? []).filter((entry) => entry.matcher === 'Bash').flatMap((entry) => entry.hooks ?? []);
    const gate = hooks.filter((hook) => hook.command === HOOK_COMMAND);
    // The gate is registered once, as a command hook.
    assert.equal(gate.length, 1, `expected one Bash hook running ${HOOK_COMMAND}, got ${JSON.stringify(hooks)}`);
    assert.equal(gate[0].type, 'command');
    // Claude Code's own timeout (seconds) is longer than the gate's limit, so the gate decides a timeout.
    assert.ok(gate[0].timeout * 1000 > core.LIMIT_MS, `timeout ${gate[0].timeout}s must exceed ${core.LIMIT_MS / 1000}s`);
  });
});

describe('AC-17: the pre-push hook is versioned and its one-time setup is documented', () => {
  test('.githooks/pre-push is an executable shell script and the README names the setup command', () => {
    // The hook is a versioned, executable shell script.
    assert.ok(readFileSync(realPrePush, 'utf8').startsWith('#!/bin/sh\n'));
    assert.notEqual(statSync(realPrePush).mode & 0o111, 0, '.githooks/pre-push must be executable');
    // The project README gives the one-time command that enables it.
    const readme = readFileSync(fileURLToPath(new URL('../../README.md', import.meta.url)), 'utf8');
    assert.ok(readme.includes('git config core.hooksPath .githooks'), 'README.md should document `git config core.hooksPath .githooks`');
  });
});
