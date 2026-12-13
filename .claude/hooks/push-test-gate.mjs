#!/usr/bin/env node
// Push test gate: no git push while scripts/verify.sh fails or cannot run.
//
//   node .claude/hooks/push-test-gate.mjs             Claude Code PreToolUse hook on Bash
//   node .claude/hooks/push-test-gate.mjs --pre-push  git pre-push hook, from the checkout
//
// Agent hook: reads the hook input JSON from stdin. A command without a git
// push invocation runs at once. For a push, the gate chooses the checkout
// (git -C, else the last earlier cd, else the input's cwd), which must be the
// main checkout or a worktree of the repository that holds this file, and
// runs scripts/verify.sh there with no arguments.
//
// Pre-push mode: tests the checkout that contains the current directory and
// ignores stdin (git's ref lines).
//
// Both modes allow with exit 0, and block with exit 2 and one reason on
// stderr, built by the same decide() in push-test-gate-core.mjs. Any
// unexpected problem blocks (fail closed). If a module cannot load, Node
// exits with 1, and the registered command's "|| exit 2" still blocks.
import { writeSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import * as common from './guard-common.mjs';
import * as core from './push-test-gate-core.mjs';

const GUARD = { label: 'push test gate', subject: 'command' };

function requestedCommand(input) {
  const toolInput = input.tool_input;
  if (toolInput === null || typeof toolInput !== 'object') common.badInput(GUARD, 'tool_input is missing');
  const command = toolInput.command;
  if (command === undefined || command === null) common.badInput(GUARD, 'command is missing');
  if (typeof command !== 'string') common.badInput(GUARD, 'command is not a string');
  return command;
}

const checkoutsOfThisRepository = () => core.repositoryCheckouts(common.repoRoot(import.meta.url));

// Runs the test command once per checkout root and blocks on the first
// result that does not allow the push.
async function verify(roots) {
  for (const root of roots) {
    const decision = core.decide(await core.runVerify(root));
    if (!decision.allow) common.block(decision.reason);
  }
}

async function agentHook() {
  const input = common.readInput(GUARD);
  const command = requestedCommand(input);
  const cwd = typeof input.cwd === 'string' ? input.cwd : '';
  const { pushes } = core.findPushes(command, cwd);
  if (pushes.length === 0) return;
  if (!isAbsolute(cwd)) common.badInput(GUARD, 'cwd is not an absolute path');
  const checkouts = checkoutsOfThisRepository();
  const roots = new Set();
  for (const push of pushes) {
    const { root, refusal } = core.chooseCheckout(push, checkouts);
    if (refusal) common.block(refusal);
    roots.add(root);
  }
  await verify(roots);
}

async function prePushHook() {
  const { root, refusal } = core.chooseCheckout({ dir: { path: process.cwd() } }, checkoutsOfThisRepository());
  if (refusal) common.block(refusal);
  await verify([root]);
}

let code = 0;
try {
  await (process.argv[2] === '--pre-push' ? prePushHook() : agentHook());
} catch (error) {
  const reason = core.redactEnvironment(
    error instanceof common.Blocked ? error.message : `${GUARD.label} could not check this command (${error?.message ?? error}); blocking.`,
  );
  try {
    writeSync(2, `${reason}\n`);
  } catch {
    // Exit 2 still blocks when stderr is unavailable.
  }
  code = 2;
}
process.exit(code);
