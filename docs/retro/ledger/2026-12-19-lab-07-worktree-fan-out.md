# Workflow retro: lab-07-worktree-fan-out

- Date: 2026-12-19
- Workflow: worktree fan-out of two `/sdd` runs (L07 lab and homework)
- Sessions (deep mode):
  - Multi-Agent Review (worktree A, `feature/agent-runner`): `9f09ed4f` spec and plan, `18795ca5` and `e894bdac` implementation stage 4, `cd35cdfa` stage 5 (review, fixes, docs). `17b20ea8` is a fork of `9f09ed4f` whose 48 messages all repeat its parent, so it is left out of every total.
  - Export to CI (worktree B, `feature/export-to-ci`): `7250e24f`, one session from spec to docs.
  - Integration (main checkout): `b3839ad6`, the lab audit, both rebases, PR Self Review, the two PRs, the merges, and this retro.
- Branches: `feature/agent-runner` (PR #14), `feature/export-to-ci` (PR #15); run files: none.

## Summary
Two features were built in parallel in two worktrees and merged in dependency order: Multi-Agent Review first (#14, merged 2026-12-19 12:22 UTC), then Export to CI (#15, rebased onto it, merged 12:37 UTC). CI on `main` was green at 12:54 UTC after one rerun of a flaky e2e job. The whole run cost 73.4M input-equivalent and 2.84M output tokens: A 33.7M, B 29.8M, integration 9.9M. The two worktrees ran at the same time for about 2.8 active hours. The main lesson: the specs fixed module boundaries but not shared numbering or local resources. Both features took migration 0023 and ADR-0001, and both used one local database and the same ports, so the integration session spent about 2.2 hours on conflicts, renumbering, and the reviews that a first-merge rebase needed.

## End-to-end check on GitHub
After the merges, Security Reviewer was exported from `main` into the public demo repository `sidor91/devdigest-ci-demo` and checked by hand (AC-60 to AC-62, all passed; details in the [Export to CI verification note](../../specs/2026-12-17-export-to-ci/verification.md)).
- Install pull request: <https://github.com/sidor91/devdigest-ci-demo/pull/1>, squash-merged; its own run passed without a review, as designed.
- Test pull request: <https://github.com/sidor91/devdigest-ci-demo/pull/2>, from a branch in the same repository.
- GitHub Actions run: <https://github.com/sidor91/devdigest-ci-demo/actions/runs/50494850240>. 2 CRITICAL findings, the required check `DevDigest Review` failed, and GitHub blocked the merge. The review took 3.65 s and cost $0.0004; the check was red 38 s after the pull request was opened.
- The run appeared on CI Runs with the repository, PR #2, commit `a603086a`, and a link to the run. No secret was found in the log or the artifact.

## Metrics
| Metric | Value | Previous run (2026-12-14 eval-pipeline) |
| --- | --- | --- |
| Subagents (by role) | 79: implementer 44 (A 24, B 20), reviewer 10 (A 3, B 7), general-purpose 9 (A 5 review forks, integration 4 PR Self Review slices), researcher 10 (A 3, B 5, integration 2), implementation-planner 2, spec-creator 2, doc-writer 2; plus 6 main sessions | 47 |
| Input-equivalent / Output, total | 73,400,829 / 2,841,165 (A 33,699,070 / 1,318,571; B 29,797,669 / 1,276,418; integration 9,904,090 / 246,176) | 54,178,309 / 2,319,973 |
| Most expensive role | implementer: 30,029,167 / 1,471,622 (41% of input); single subagent: B T6 export use cases, 2,541,781 | implementer 32,884,675 (61%) |
| Session span | First worktree session 2026-12-17 18:25 UTC to green CI on `main` 2026-12-19 12:54 UTC: 42h29m wall-clock, including two nights. Active time by 10-minute buckets with assistant activity: A about 6.8h, B about 4.8h, integration about 2.2h | 18h36m |
| Parallel overlap | A and B active in the same 10-minute bucket: 17 buckets, about 2.8h, between 2026-12-17 18:20 and 2026-12-18 12:50 UTC | not applicable |
| Follow-up messages | A 7, B 9, integration 0 | 10 |
| Verify / review loops | A: review, fix, re-review; B: review, two fix rounds with re-review; integration: one PR Self Review over 4 slices, 0 CRITICAL | 0/3 / 3/3 |
| Failed tool calls (hook/permission/command/other) | A 6/0/9/2; B 8/0/15/5; integration 0/0/10/0 | 5/0/10/3 |
| Merge conflicts | Rebase A onto `main`: 0. Rebase B onto A: 12 files resolved by hand (`eval-ci.ts`, `config.ts`, `modules/index.ts`, `hooks/index.ts`, `AppShell.test.tsx`, `AgentEditor.tsx`, `AgentEditor/constants.ts`, migration journal and 0023 snapshot, onboarding test, client and server README), 3 append-only docs merged by keeping both sides (two INSIGHTS, GLOSSARY), plus 2 number collisions (migration 0023, ADR-0001). Rebase B onto `main` after #14: 0. | not applicable |
| Files changed by both worktrees | 9: `GLOSSARY.md`, `client/INSIGHTS.md`, `client/README.md`, `AppShell.test.tsx`, `client/src/lib/hooks/index.ts`, `client/src/vendor/ui/nav.ts`, `server/INSIGHTS.md`, `server/README.md`, `server/src/db/migrations/meta/_journal.json` | not applicable |
| CI reruns and fixes after the PRs | 1 flaky test fixed and pushed (#14, `multi-run.it.test.ts`, 1 ms rounding), 2 job reruns (#15 postgres tests, `main` e2e web), informational workflow eval failed 2 of 2 runs on #14 (same case, also flaky on the lab-06 branch) | no data |
| User questions | AskUserQuestion: A 16, B 10, integration 0 (questions there went through the next-step box) | 22 |

## Timeline
| # | Start (UTC) | Session | Main model | Work | Span | Input-equivalent | Output | Subagents |
| --- | --- | --- | --- | --- | --- | ---: | ---: | ---: |
| 1 | 12-17 18:28 | A `9f09ed4f` | opus | Spec, research, plan | 4.1h | 7,339,619 | 316,693 | 5 |
| 2 | 12-17 18:29 | B `7250e24f` | sonnet | Spec, ADR, plan, T1-T12, two review rounds, docs | 18.3h | 29,797,669 | 1,276,418 | 35 |
| 3 | 12-17 22:37 | A `18795ca5` | opus | Implementation, stage 4 part 1 | 9.3h | 7,327,253 | 310,716 | 10 |
| 4 | 12-18 07:53 | A `e894bdac` | opus | Implementation, stage 4 part 2 | 4.5h | 6,831,767 | 296,733 | 7 |
| 5 | 12-18 12:24 | A `cd35cdfa` | opus | Review, fixes, PR Self Review, benchmark, docs | 5.8h | 12,200,431 | 394,429 | 16 |
| 6 | 12-19 10:55 | integration `b3839ad6` | opus | Lab audit, rebases, PR Self Review, PRs, merges, retro | 2.2h | 9,904,090 | 246,176 | 6 |

## Per agent
### Worktree A main sessions - Multi-Agent Review
- Went well: the spec marks every item build or reuse; the 1-vs-3 agent measurement was recorded with real numbers (6.6 s and $0.0018 against 7.2 s and $0.0034).
- Hard: four sessions for one feature. Each new session reloaded the spec and plan, so the main sessions read 10.5M input-equivalent, against 5.1M for B's single session.
- Duplicated: no data on repeated reads across sessions (the script reports per session).
- Missed: the spec had no merge order, no shared-file ownership and no verification commands (lab audit). Parallel execution, which the lab calls existing, had to be built.

### Worktree B main session - Export to CI
- Went well: one session from spec to docs. The ADR settled the ingest channel before coding, and the workflow safety rules came out complete (pins, permissions, no `pull_request_target`, no expressions in `run`).
- Hard: the spec-creator ran with 6 follow-ups. The runner contract stayed `[NEEDS CLARIFICATION]` because agent-runner lived on the other branch.
- Duplicated: no data.
- Missed: migration 0023 and ADR-0001 were already taken on the lab-06 branch, and the branch started from `main` before lab-06 merged. It does not read Multi-Agent Review attribution, and the CI tab has no workflow version. The replace-agent case broke the runner's one-manifest rule (found and fixed at integration, AC-69).

### Implementers (44)
- Went well: every plan task landed as its own commit; client and server tests were green after each rebase.
- Hard: B's implementers ran with long spans in the transcripts (87-278 minutes each). This probably includes queue and idle time, so durations per agent are not reliable here.
- Duplicated: no data.
- Missed: reviewers found WARNINGs that the implementers left, for example the wizard state when the repository changes and a silent failed cancel.

### Reviewers and PR Self Review (10 reviewers, 9 general-purpose)
- Went well: the integration PR Self Review ran 4 module slices in parallel, each about 5-6.5 minutes, with 0 CRITICAL. It found real issues: a stale `devdigest/ci` branch after a squash merge, and a queued run that marks the PR cost as partial.
- Hard: no data.
- Duplicated: no data.
- Missed: none of the in-worktree reviews caught the migration or ADR number collisions, because each saw only its own branch.

## Cross-agent
- Duplicated information: both worktrees edited the same 9 files, mostly docs and the sidebar.
- Handoff gaps: B depended on agent-runner, which was imported only on branch A, so B was built against a stub bundle and its runner contract was confirmed only after the rebase.
- Avoidable user questions: no data.

## Trend
Total cost rose from 54.2M to 73.4M input-equivalent for two features instead of one. Per feature, A (33.7M) and B (29.8M) are each below the previous run. The implementer share fell from 61% to 41%. The integration session (13% of input) is a new cost this workflow adds. Earlier proposals: no data on whether they moved.

## Proposals
| ID | Target | Change | Evidence | Expected effect | Cost | Status |
| --- | --- | --- | --- | --- | --- | --- |
| R1 | spec-creator role and spec template | Add required sections for parallel work: owned paths, shared files and who may change them, merge order, verification commands | Lab audit found all four missing from both specs | Fewer integration-time decisions | small | applied: `.claude/agents/spec-creator.md`, `.codex/agents/spec-creator.toml`, `docs/specs/_template.md`, `docs/specs/README.md` (new `## Parallel work` section), `.claude/skills/sdd/SKILL.md` (stage 2 passes the parallel branches) |
| R2 | spec template, shared numbering | Reserve migration and ADR numbers per worktree in the spec, starting from the target branch's latest | Migration 0023 and ADR-0001 collided | No renumbering at rebase | small | applied with R1: Parallel work reserves migration and ADR numbers; ADR naming takes the reserved number; the sdd caller supplies each branch's highest numbers |
| R3 | worktree setup (`scripts/dev.sh` or a worktree note) | Give each worktree its own database name and ports from an env file | Both worktrees used one database and ports 3000/3001; the lab check asks for this | No shared local state | medium | applied: `scripts/dev.sh` (a new `server/.env` in a linked worktree gets `devdigest_<folder>` and the first free ports from 3300/3301; the database is created in the shared container; ports come from `server/.env`), `README.md`. Checked in a temporary worktree: 27 migrations in its own database, rerun idempotent. The same change fixes the runner build on a fresh install (`--ignore-scripts`, failure only warns) |
| R4 | workflow: start branches from the merged base | Start a parallel branch only from a merged base, and import shared packages such as agent-runner in a separate first PR | B started before lab-06 merged; agent-runner lived only on A | Fewer rebase conflicts; B tests the real runner | small | proposed (not offered in this retro's question; still open) |
| R5 | e2e flows 08 and 15, `server/INSIGHTS.md` | Wait for the page before the first click in flows 08 and 15; note the JS Date against Postgres rounding trap | Flaky e2e on `main`; 1 ms test failure on #15 | Fewer CI reruns | small | applied: `e2e/specs/08-skills.flow.json`, `e2e/specs/15-eval-dashboard.flow.json`, `e2e/INSIGHTS.md`, `server/INSIGHTS.md`; isolated `./scripts/e2e.sh` passed 16/16 |

## Data gaps
- Human review time: no data in the transcripts.
- Cost in USD of the agent work: not computed (tokens only).
- The agent-runner import session (worktree `feature-lab-and-homework-07`) has no transcript on disk, so it is not counted.
- Per-agent durations in session B look inflated by queue or idle time.
- The integration session is still open; its numbers are taken at the time of writing.
- Found while applying R3: on a fresh clone, `pnpm install` in `agent-runner` fails under pnpm 12 (esbuild build script not approved), and the earlier `dev.sh` step stopped the whole stack. Fixed in the same change.
