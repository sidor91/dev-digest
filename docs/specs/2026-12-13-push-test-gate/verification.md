# Verification note: Push test gate

Spec: [SPEC-2026-12-13-push-test-gate](spec.md).
Branch: `feature/lab-and-homework-06`.

## Setup (AC-17)

2026-12-14: the maintainer agreed to enable the pre-push hook, and
`git config core.hooksPath .githooks` was run once in the worktree of this
branch. The value lives in the shared repository configuration:
`git -C <main checkout> config --get core.hooksPath` also prints `.githooks`.
Until this branch is merged, the main checkout has no `.githooks/` folder, so
git finds no pre-push hook there and pushes from it are not gated.

## Live checks (AC-14, AC-17)

Both checks pushed to a local bare repository created for the test, so a push
that got through would not reach GitHub.

| Date | Check | Command | Result |
| --- | --- | --- | --- |
| 2026-12-14 | AC-14: agent push with a red check, in an interactive trusted Claude Code session | A temporary test `reviewer-core/test/push-gate-live-check.test.ts` with `expect(1).toBe(2)`, then `git push <local bare repo> HEAD:refs/heads/gate-live-check` from the Bash tool | Blocked before the command ran: "push test gate: scripts/verify.sh failed (exit 1). Failed checks: reviewer-core: npm test". The check log showed 1 failed and 59 passed tests. The bare repository had no refs afterwards. The temporary test was deleted. |
| 2026-12-14 | AC-17: git runs the versioned hook | The same push with all checks green, under `GIT_TRACE=1` | Git started `.githooks/pre-push`, which ran `scripts/verify.sh` again (about 95 seconds), and the push went through. |

## Real refused push (AC-19)

Open. AC-19 needs one real refused push from normal work over several working
sessions. The live check above is a staged test, not that record. When the
gate refuses a real push, add the date, the refused command, the failed check
and the fix here, with secrets removed.
