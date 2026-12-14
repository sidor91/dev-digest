# Spec: Push test gate

Spec ID: SPEC-2026-12-13-push-test-gate
Status: approved
Supersedes: none

Related documents:
[SPEC-2026-12-13-eval-pipeline](../2026-12-13-eval-pipeline/spec.md),
[verification note](verification.md). AC-14 and AC-17 were checked live on
2026-12-14; AC-19 waits for a real refused push.

## Problem and why

Agents in Claude Code sessions and the maintainer in a terminal can push a
branch whose checks fail. The PR Self Review skill asks for a review before a
push, but it is an instruction to a model, not a mechanical block. A model can
skip it, and a prompt-based hook gives a soft answer that depends on the
model.

The push test gate makes "no push with red tests" mechanical. Before a push,
it runs one fixed test command, `scripts/verify.sh`, and refuses the push when
the command fails, cannot run or runs too long. It works in two places that
share one decision:

- a Claude Code command hook on the Bash tool, for agent sessions in this
  repository;
- a git pre-push hook, for the maintainer's own terminal pushes and for any
  other tool that pushes through git.

It never runs text taken from the command, a branch or a pull request, and it
never prints secrets. PR Self Review stays a separate, optional check; the
gate does not replace it.

## Goals / Non-goals

### Goals

- G-1: In a Claude Code session of this repository, a Bash command that
  pushes with git does not run while the fixed test command fails or cannot
  run.
- G-2: A `git push` from a terminal, or from any tool that pushes through git
  in a checkout with the hook installed, is refused under the same rule.
- G-3: Every refusal says why: the failed checks and their log paths, the
  missing installation, the time limit, or the directory that cannot be
  verified.
- G-4: The gate runs only a fixed command with fixed arguments and never
  prints environment values or secrets.
- G-5: The gate is proven in real use: after several working sessions, one
  real refused push is recorded.

### Non-goals

- A prompt hook, or any model call in the gate.
- Replacing PR Self Review or changing its skill.
- Codex hook registration (`.codex/hooks.json`). Codex pushes made through
  git are covered by the pre-push hook.
- Gating `gh pr create` or `gh pr merge`.
- Changes to CI workflows or to `scripts/verify.sh` itself.
- Running the server integration tests (`--integration`, which needs
  Docker) or browser e2e tests before a push.
- Skipping the pre-push tests after a recent agent-hook pass. An agent push
  runs the tests twice (see Edge cases).
- Preventing `git push --no-verify` in a terminal. Git skips pre-push hooks
  by design. The agent hook still checks such a command (AC-9).

## User stories

- US-1: As the maintainer, I want an agent's push refused while the tests are
  red or cannot run, so that broken code does not reach the remote.
- US-2: As the maintainer, I want my own terminal pushes checked by the same
  rule, so that one rule covers every push.
- US-3: As the maintainer, I want a refusal to name what failed and where the
  log is, so that I can fix it quickly.
- US-4: As the maintainer, I want the gate never to run text from a command
  or a pull request and never to print secrets, so that nobody can abuse it.
- US-5: As the maintainer, I want a recorded real case that the gate caught,
  so that I and other readers can see that it works outside tests.

## Acceptance criteria (EARS)

"This repository" means the git repository that contains the gate's own
files: its main checkout and every worktree listed by `git worktree list`.

### Agent sessions (Claude Code command hook)

- AC-1: WHEN a Claude Code session in this repository is about to run a Bash
  command that contains a git push invocation, the system shall first run the
  fixed test command `scripts/verify.sh`, with no arguments, from the root of
  the checkout chosen by AC-10. (Source: US-1. Verify: unit.)
- AC-2: WHEN the test command exits with 0, the system shall let the Bash
  command run unchanged. (Source: US-1. Verify: unit.)
- AC-3: IF the test command exits with 1, which means a check failed or timed
  out, THEN the system shall block the Bash command with a reason that names
  each failed check and its log path, taken from the test command's summary
  table. (Source: US-3. Verify: unit.)
- AC-4: IF the test command exits with 3, which means a needed package is not
  installed, THEN the system shall block the Bash command with a reason that
  names the install commands from the test command's summary.
  (Source: US-3. Verify: unit.)
- AC-5: IF the test command exits with 2 or any other non-zero code, is ended
  by a signal, or cannot start, THEN the system shall block the Bash command
  with a reason that names the exit code or the start error.
  (Source: US-3. Verify: unit.)
- AC-6: IF the test command runs longer than 8 minutes, THEN the system
  shall stop it and its child processes and block the Bash command with the
  reason "Tests did not finish within 8 minutes". (Source: US-1. Verify: unit.)
- AC-7: IF the hook input is not valid JSON, has no string
  `tool_input.command`, or the gate fails for any internal reason, THEN the
  system shall block the Bash command with a reason, and shall never let it
  run (fail closed). (Source: US-1. Verify: unit.)
- AC-8: WHEN a Bash command contains no git push invocation, the system shall
  let it run without running the test command. (Source: US-1. Verify: unit.)
- AC-9: The system shall recognise a git push invocation in all of these
  forms:
  - a simple command;
  - a part of a compound command after `&&`, `||`, `;`, `|` or a newline;
  - with git options before the subcommand, such as `git -C <dir> push`;
  - with any push options, including `--no-verify` and `--force`.

  (Source: US-1. Verify: unit.)
- AC-10: The system shall choose the directory to test as follows:
  - the `<dir>` of `git -C <dir>` in the push invocation, if present;
  - otherwise, the `<dir>` of the last `cd <dir>` that comes before the push
    in the same command;
  - otherwise, the hook input's `cwd`.

  A relative `<dir>` is resolved against `cwd`. The system shall run the test
  command from the root of the checkout that contains that directory.
  (Source: US-1. Verify: unit.)
- AC-11: IF the chosen directory is not inside this repository's main
  checkout or one of its worktrees, or cannot be resolved without evaluating
  shell syntax (for example it contains `$`, `~`, a backtick or `$(`), THEN
  the system shall block the Bash command with the reason "Cannot verify a
  push from <dir>: not a checkout of this repository". It shall not run the
  test command. (Source: US-1, US-4. Verify: unit.)
- AC-12: The system shall run only the fixed test command with its fixed
  argument list. It shall not pass, evaluate or execute any part of the Bash
  command, remote or branch names, commit messages or pull request text. It
  reads a directory path from the command only to choose the checkout
  (AC-10). (Source: US-4. Verify: unit.)
- AC-13: The system shall build a refusal reason only from:
  - the test command's exit code and its summary table;
  - the names of failed checks, their log paths and install commands;
  - the chosen directory (AC-11).

  The reason shall be at most 20 lines and shall not include environment
  variable values or the content of check logs.
  (Source: US-4. Verify: unit.)
- AC-14: The system shall register the hook in the project settings of this
  repository, so that it applies to every Claude Code session and subagent in
  a trusted checkout, not only to one agent role. The hook's own timeout
  shall be longer than the 8-minute limit of AC-6.
  (Source: US-1. Verify: manual.)

### Terminal pushes (git pre-push hook)

- AC-15: WHEN `git push` runs in a checkout of this repository whose git
  configuration points `core.hooksPath` at the repository's versioned hooks
  folder, the system shall run the same fixed test command from that
  checkout's root. It shall abort the push on every condition of AC-3 to AC-7
  with the same reason. (Source: US-2. Verify: unit.)
- AC-16: WHEN the test command exits with 0 in the pre-push hook, the system
  shall let the push continue. (Source: US-2. Verify: unit.)
- AC-17: The repository shall keep the pre-push hook in a versioned hooks
  folder, and the project README shall document the one-time command that
  enables it: `git config core.hooksPath <folder>`. Because the setting is
  stored in the shared repository configuration, it shall apply to the main
  checkout and to every worktree. (Source: US-2. Verify: manual.)

### Shared decision and real use

- AC-18: The system shall give the same allow or block decision and the same
  reason text in the agent hook and in the pre-push hook for the same test
  command result. (Source: US-3. Verify: unit.)
- AC-19: WHEN the gate has been in use for several working sessions, the
  maintainer shall record one real refused push in the verification note of
  this spec. The record shall give the date, the refused command, the failed
  check and how it was fixed, with secrets removed.
  (Source: US-5. Verify: manual.)

## Edge cases

- An agent push in a session runs the tests twice: once in the agent hook,
  and once in the pre-push hook that the push itself triggers. This is
  accepted (see Non-goals).
- `echo "git push"` or a commit message that contains the words "git push":
  the agent hook treats a quoted string as text. If the parser cannot tell,
  it runs the tests (a false alarm costs time, not safety).
- `cd <dir>` in an earlier, separate Bash call: the hook sees only the
  current command, so the session's `cwd` from the hook input applies
  (AC-10).
- A push of another repository from a session of this repository, such as
  `cd ~/other && git push`: blocked (AC-11).
- A push of a branch with no changes against `main`: the test command selects
  no checks and exits with 0, so the push is allowed.
- Only `docs/` or a package's `specs/` changed: the test command selects
  little or nothing and exits quickly.
- A push from a worktree under `.claude/worktrees/`: the test command runs in
  that worktree (AC-10). If the worktree has no `node_modules`, the result is
  exit 3 and a refusal (AC-4).
- A session that started in another checkout: `$CLAUDE_PROJECT_DIR` points to
  the starting checkout (root `INSIGHTS.md`, 2026-12-06). The gate does not
  use it to choose where tests run.
- An untrusted workspace or a `claude -p` session: Claude Code does not run
  project hooks there (root `INSIGHTS.md`, 2026-12-05). The pre-push hook
  still applies.
- Claude Code's own hook timeout must be longer than the gate's limit
  (AC-14), so the gate, not Claude Code, decides a timeout. A Claude Code
  hook that times out does not block by itself.
- `core.hooksPath` is not set in a clone: terminal pushes are not gated there
  until the one-time command runs (AC-17). Agent pushes are still gated by
  the agent hook.
- Test output that contains text that looks like instructions to the agent:
  only summary lines reach the refusal reason, and they are capped (AC-13).

## Non-functional

- **Time.** The server unit tests take about 5.5 s, the server type check
  3.7 s and the reviewer-core tests 1.4 s. A server-only change is checked in
  about 10 to 15 s. A client change adds format, lint, type check and tests.
  The full run was not timed. The 8-minute limit (AC-6) is far above these
  times.
- **Docker.** `scripts/verify.sh` without arguments does not run the
  integration tests and does not need Docker.
- **Fail closed.** Every unexpected condition blocks, like the existing
  project guards (`.claude/hooks/guard-common.mjs`: `runGuard`).
- **No model calls and no network** besides what the test command itself
  does.
- **Portability.** The hooks need only Node.js and git, like
  `scripts/verify.sh`.

## Inputs (provenance)

- Hook input `tool_input.command` and `cwd`, the block contract (exit code 2
  with a stderr reason), and the hook `timeout` setting: Claude Code hooks
  documentation (https://code.claude.com/docs/en/hooks), as reported by
  research.
- Input reading and fail-closed blocking style: [reused: project hook guards]
  (`.claude/hooks/guard-common.mjs`: `readInput`, `runGuard`, `Blocked`;
  `.claude/hooks/planner-bash-guard.mjs` as the nearest Bash guard).
- The fixed test command and its exit codes 0, 1, 2 and 3: [reused: local
  verify script] (`scripts/verify.sh`, which runs `scripts/verify.mjs`;
  `TESTING.md`, "Local verify script").
- The template's two examples:
  - a prompt hook with the matcher `"Bash(git push*)"`, which research found
    is probably not a valid matcher;
  - a command hook that reads `tool_input.command`, blocks with exit 2 and
    fails open.

  This gate follows the command-hook style but fails closed.

## Untrusted inputs

- The Bash command text comes from a model and may echo pull request or issue
  text. The gate only scans it for a git push invocation and a directory path
  (AC-10). It never runs it, passes it to the test command, or prints it
  beyond the chosen directory.
- A directory path taken from the command is used only after it resolves,
  without shell evaluation, to a checkout of this repository (AC-11).
- Branch names, remote names, commit messages and pull request text are never
  read.
- The test command's output may contain arbitrary text from test names and
  error messages. Only summary lines reach the reason (AC-13). The agent
  receives the reason as tool feedback and should treat it as data.
- No environment variables or secrets are printed.

## Design review

There are no visual designs. The request describes the expected style: a
command hook (not a large prompt hook) that receives the command, runs a fixed
test command and returns a block when it fails, in the style of the
template's two example hooks. Gaps the request leaves open, closed here with
the user:

- the behavior when tests cannot run (AC-4, AC-5, AC-7: block);
- the time limit (AC-6: 8 minutes);
- recognising compound commands (AC-9);
- the checkout to test, and pushes from outside this repository (AC-10,
  AC-11);
- the double run in agent sessions (accepted, Non-goals);
- how the pre-push hook is installed (AC-17: `core.hooksPath`).

## Module interactions

```mermaid
flowchart TD
  agentCmd([Agent Bash command]) --> hook[Claude Code PreToolUse command hook]
  termPush([git push in a terminal or another tool]) --> prePush[git pre-push hook]
  hook --> isPush{Contains a git push invocation?}
  isPush -- no --> allowCmd[Allow, no tests]
  isPush -- yes --> pickDir[Choose directory: git -C, last cd, or cwd]
  pickDir --> inRepo{Inside this repository or a worktree?}
  inRepo -- no --> blockDir[Block: cannot verify this directory]
  inRepo -- yes --> verify[Run scripts/verify.sh, fixed arguments, 8 min limit]
  prePush --> verify
  verify --> result{Exit code}
  result -- 0 --> allow[Allow the push]
  result -- 1 --> blockFail[Block: failed checks and log paths]
  result -- 3 --> blockSetup[Block: install commands]
  result -- other or start error --> blockErr[Block: exit code or error]
  verify -- time limit reached --> blockTime[Block: tests did not finish]
```

Contract between the hooks and the test command: the hooks start
`scripts/verify.sh` with no arguments in the chosen checkout root and read
only its exit code and its final summary table. The agent hook blocks with
exit code 2 and one reason on stderr. The pre-push hook aborts the push with a
non-zero exit and prints the same reason.

## [NEEDS CLARIFICATION: ...]

None.
