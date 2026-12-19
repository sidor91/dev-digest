# Verification note: Export to CI

Spec: [SPEC-2026-12-17-export-to-ci](spec.md).
Code: `main` at `4e4db64a` (PR #15 merged).

## Manual steps AC-60, AC-61 and AC-62: end-to-end run on GitHub

Status: done on 2026-12-19, with the user's approval for every GitHub step.
All three criteria passed.

### Setup

- Repository: [`sidor91/devdigest-ci-demo`](https://github.com/sidor91/devdigest-ci-demo),
  a new public repository made for this check from the small TypeScript code
  of the AC-38 sandbox (`api/`, `service/`, `db/`, `docs/architecture.md`).
  It is public because a GitHub Free account enforces rulesets only on
  public repositories.
- Studio: a separate local stack in a fresh worktree of `origin/main`, on the
  `devdigest_ci` database and ports 3100 (web) and 3101 (API). The
  agent-runner was built into `agent-runner/dist` before the export.
- GitHub token in the studio: scopes `repo`, `user`, `workflow`.
- Agent: Security Reviewer, `openrouter` / `deepseek/deepseek-v4-flash`,
  "Fail CI on" `critical` (the default).
- Wizard choices: GitHub Actions; triggers `opened` and `synchronize`; post
  results as a GitHub review; install by pull request.

### Install pull request

- The wizard committed 6 files to `devdigest/ci` and opened
  [PR #1 "Add DevDigest CI review"](https://github.com/sidor91/devdigest-ci-demo/pull/1):
  `.devdigest/agents/security-reviewer.yaml`, `.devdigest/memory.jsonl`
  (empty), `.devdigest/runner/` (3 files, 1.6 MB) and
  `.github/workflows/devdigest-review.yml`.
- Manual review of the workflow:
  - Triggers: only `pull_request` with `opened` and `synchronize`. There is
    no `pull_request_target`.
  - Permissions: exactly `contents: read` and `pull-requests: write`.
  - Secrets: `OPENROUTER_API_KEY` and `GITHUB_TOKEN` come only from
    `secrets.*`. The manifest has no key, token, or secret.
  - Code from the pull request: every `${{ … }}` value reaches a `run`
    script only through `env`. Before the review, `.devdigest/` is replaced
    with the copy at the base commit (AC-63), so the pull request cannot
    change its reviewer.
  - Pinned actions: `actions/checkout@3d3c42e…` (v7.0.1),
    `actions/setup-node@8fccf15…` (v7.2.0) and
    `actions/upload-artifact@cf430e0…` (v7.0.2), checked against the tags
    of each action repository.
  - Limits: `timeout-minutes: 15` and a `concurrency` group per pull
    request with `cancel-in-progress`.
- The install pull request's own run
  ([50494510866](https://github.com/sidor91/devdigest-ci-demo/actions/runs/50494510866))
  passed without a review and with the notice "DevDigest is not installed on
  the base branch yet" (AC-66).
- `OPENROUTER_API_KEY` was added by the user under Settings → Secrets and
  variables → Actions. PR #1 was squash-merged as `4e822f00`, and the
  `devdigest/ci` branch was deleted after the merge, so a later install does
  not start from a stale branch.
- A ruleset "Require DevDigest Review" on the default branch requires a pull
  request and the status check `DevDigest Review` from GitHub Actions.

### Test pull request

- [PR #2 "feat: search a user's orders by note text"](https://github.com/sidor91/devdigest-ci-demo/pull/2),
  from the branch `feat/order-search` in the same repository (not a fork),
  head commit `a603086a926f1995573b9f684cb426fe691c25c0`. It adds a search
  query that builds SQL from user input.
- Run: [GitHub Actions run 50494850240](https://github.com/sidor91/devdigest-ci-demo/actions/runs/50494850240).
  The runner log ends with `findings=2 blockers=2 gateTriggered=true
  posted=github_review`, and the job failed with exit code 1.

| Criterion | Result | Evidence |
| --- | --- | --- |
| AC-60: result published as configured | Passed | `github-actions[bot]` left a review with state `CHANGES_REQUESTED`, "2 findings · 2 critical", and two inline comments: SQL injection at `service/search.ts:4` and missing authorization at `api/search.ts:6`, both critical |
| AC-61: CRITICAL turns the required check red | Passed | Check `DevDigest Review` = `FAILURE`; GitHub reports PR #2 as `mergeStateStatus: BLOCKED` |
| AC-62: no secret in logs or artifact | Passed | The log (276 lines) shows both secrets only as `***`; no match for `sk-or-v1-`, `ghs_`, `ghp_`, `gho_` or `github_pat_`, and no match for the local OpenRouter key value. The `devdigest-result` artifact holds only `devdigest-result.json` (counts, cost, duration, agent, version, PR number) and `devdigest-run.json` (commit SHA, repository, PR number) |
| AC-62: CI Runs shows the run | Passed | CI Runs lists `sidor91/devdigest-ci-demo`, `#2`, Security Reviewer, Blocked, 2 findings, $0.0004, 4 s. "View run" opens run 50494850240 and `#2` opens the pull request. The stored CI run has commit SHA `a603086a…` and links to `agent_runs` row `2ca851b5` with `source = 'ci'` |

### Numbers

| Run | Review time | Cost (USD) | Findings |
| --- | --- | --- | --- |
| 50494850240 | 3.65 s (runner); job 17 s; 38 s from opening PR #2 to the red check | 0.00040221 | 2 critical |

### Notes

- The agent's CI tab showed "Active in 1 repo" with the installation
  `Active`, config version `v1`, and the run in "Recent CI runs".
- Collection ran when CI Runs was opened, about one minute after the job
  finished, as the spec describes (no webhook).
- The PR #2 review also flagged missing authorization in a handler that
  takes `userId` as an argument. This is the model's judgement on a demo
  diff and is recorded as reported.
