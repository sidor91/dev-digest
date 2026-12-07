# Workflow retro: project-context-folder

- Date: 2026-12-07
- Workflow: /sdd
- Session: bb2d9fbc-5191-4c3f-ab43-3d95cf6bbb47 (spec), 44c5f4a7-f1c9-458e-b48b-adb116d7fe99 (plan to report), d83e5e50-8ed5-47ea-bfd5-befc2ea4ed8a (AC-38), 8e43f9c3-6945-4d02-9a3d-eeecf9315af3 (hook discussion), 4a89468d-0f8c-4bc8-9e27-0f1dd7810af6 (PR Self Review and commit), 838910b1-18e6-4df8-85fc-cafd20078fe8 (PR Self Review fixes); mode: deep
- Branch: feature/lab-and-homework-05 (commit 0a9a1b4, not pushed); run file: .scratch/project-context-folder/sdd-run.md

## Summary

The run shipped the feature: 12 plan tasks, 134 files, AC-1..AC-37 met in review,
AC-38 passed by hand, final `scripts/verify.sh --integration` 13/13 and e2e 11/11.
It cost 33.6M Input-equivalent and 1.32M Output tokens over six sessions; the 14
`implementer` runs took 41% of the input. The main lesson: four of the five
follow-up sessions started in the throwaway worktree `project-context-folder-c1a1bb`
instead of the lab-05 worktree, so role hooks and the app's worktree guard refused
writes (8 hook refusals), the main session had to save the plan itself, and one
`implementer` wrote around the refusal through Bash. Second lesson: the review loop
used 3 of 3 rounds, yet PR Self Review still found 4 warnings, two of them
continuations of findings the loop had "fixed".

## Metrics

| Metric | Value | Previous run |
| --- | --- | --- |
| Subagents (by role) | 29: implementer 14, researcher 5, general-purpose 3 (PR Self Review), spec-creator 1, implementation-planner 1, reviewer 1, doc-writer 1; plus 6 main sessions | none (first ledger) |
| Input-equivalent / Output, total | 33,581,399 / 1,322,823 (cache reads 96.5% of all tokens) | none |
| Most expensive role | implementer: 13,703,061 / 658,822 (41% of input); main sessions together 12,365,950 / 317,515 | none |
| Session span | 2026-12-06 15:50 to 2026-12-07 15:38 UTC; active: spec 1h33m, plan to report 3h41m, AC-38 31m, PR Self Review 1h22m | none |
| Follow-up messages | 14 (spec-creator 1, implementation-planner 2, reviewer 3, T6 3, T5 3, T10 1, S1 fixer 1) | none |
| Verify / review loops | 0/3 / 3/3 | none |
| Failed tool calls (hook/permission/command/other) | 8 / 1 / 32 / 9 | none |
| Files read by 3+ participants | 25 listed in the plan-to-report session (plus 91 more read by 2+) | none |
| User questions | 16 AskUserQuestion calls (5 spec, 7 plan to report, 4 AC-38); waits 55m, 71m, 7m | none |

## Timeline

Times are UTC. Durations of agents that received follow-ups include idle time
between messages.

| # | Start | Role | Model | Task | Duration | Input-equivalent | Output | Follow-ups |
| ---: | --- | --- | --- | --- | --- | ---: | ---: | ---: |
| 0 | 12-06 15:50 | main | opus | Spec stage, later orchestration (session bb2d9fbc) | 28h37m span | 3,811,934 | 94,408 | - |
| 1 | 12-06 15:54 | spec-creator | opus | Spec for Project Context Folder | 44m | 499,588 | 54,279 | 1 |
| 2 | 12-06 15:58 | researcher | sonnet | R1+R2 run executor and trace | 49s | 77,197 | 6,738 | 0 |
| 3 | 12-06 15:58 | researcher | sonnet | R3+R7 client groundwork | 1m | 68,967 | 8,583 | 0 |
| 4 | 12-06 15:58 | researcher | sonnet | R4 agent and skill storage | 39s | 72,831 | 5,362 | 0 |
| 5 | 12-06 15:58 | researcher | sonnet | R5+R6 tokens and file discovery | 13m41s | 81,610 | 5,320 | 0 |
| 6 | 12-06 17:04 | researcher | sonnet | How upstream handled doc editing | 35s | 56,775 | 4,653 | 0 |
| 7 | 12-06 17:23 | main | opus | Plan to report (session 44c5f4a7) | 3h41m | 4,199,828 | 112,104 | - |
| 8 | 12-06 17:24 | implementation-planner | opus | Plan T1..T12 | 23m50s | 1,873,403 | 99,363 | 2 |
| 9 | 12-06 17:49 | implementer | opus | T1 reviewer-core block | 5m48s | 706,709 | 34,938 | 0 |
| 10 | 12-06 17:49 | implementer | opus | T2 matcher and git listing | 9m14s | 1,116,881 | 57,055 | 0 |
| 11 | 12-06 18:46 | implementer | opus | T3 contracts, config, columns | 4m41s | 767,706 | 29,167 | 0 |
| 12 | 12-06 18:46 | implementer | opus | T6 run-time reader (+ S2, S4, round 2-3 fixes) | 2h11m | 2,071,531 | 84,486 | 3 |
| 13 | 12-06 18:52 | implementer | opus | T4 discovery API | 8m18s | 973,993 | 46,031 | 0 |
| 14 | 12-06 18:52 | implementer | opus | T8 Project Context page | 7m46s | 854,594 | 48,749 | 0 |
| 15 | 12-06 18:52 | implementer | opus | T11 run drawer specs | 3m38s | 383,453 | 23,967 | 0 |
| 16 | 12-06 18:52 | implementer | opus | T7 run wiring and trace | 7m6s | 857,117 | 44,018 | 0 |
| 17 | 12-06 19:00 | implementer | opus | T9 skill Context tab | 10m20s | 1,163,778 | 69,349 | 0 |
| 18 | 12-06 19:00 | implementer | opus | T5 attachment API (+ A1, round 2-3 fixes) | 1h57m | 1,865,086 | 64,654 | 3 |
| 19 | 12-06 19:10 | implementer | opus | T10 agent Context tab (+ S5 fix) | 1h23m | 1,328,514 | 57,152 | 1 |
| 20 | 12-06 20:02 | implementer | opus | T12 e2e flows | 6m2s | 520,286 | 25,672 | 0 |
| 21 | 12-06 20:09 | reviewer | opus | Review, 3 reruns | 49m55s | 2,633,497 | 69,579 | 3 |
| 22 | 12-06 20:32 | implementer | opus | Fix S1 tokenizer and S6 (+ N1) | 15m58s | 813,741 | 58,401 | 1 |
| 23 | 12-06 20:32 | implementer | opus | Fix A2 enabled-link rule | 2m40s | 279,673 | 15,183 | 0 |
| 24 | 12-06 21:00 | doc-writer | sonnet | Docs and INSIGHTS | 3m8s | 382,998 | 24,283 | 0 |
| 25 | 12-07 09:05 | main | opus | AC-38 manual check (session d83e5e50) | 30m34s | 1,354,701 | 34,787 | - |
| 26 | 12-07 09:06 | main | opus | Discuss e2e files written around the hook (session 8e43f9c3) | 2m16s | 473,119 | 12,510 | - |
| 27 | 12-07 14:16 | main | opus | PR Self Review and commit (session 4a89468d) | 1h22m | 974,077 | 22,028 | - |
| 28 | 12-07 14:16 | general-purpose | opus | Review server module | 5m19s | 722,746 | 30,143 | 0 |
| 29 | 12-07 14:16 | general-purpose | opus | Review client module | 3m55s | 706,242 | 23,715 | 0 |
| 30 | 12-07 14:16 | general-purpose | opus | Review reviewer-core, e2e, repo files | 2m18s | 336,535 | 14,468 | 0 |
| 31 | 12-07 15:28 | main | opus | Fix PR Self Review warnings (session 838910b1) | 8m2s | 1,552,291 | 41,678 | - |

## Per agent

### #0, #7 main - spec stage and plan to report
- Went well: kept the run file complete (decisions, gates, every agent report, fix rounds, token table); ran waves of parallel implementers with disjoint files; verify passed on the first try in every round (verify loop 0/3).
- Hard: session bb2d9fbc started in `project-context-folder-c1a1bb` and moved into lab-05; the three children it started with `cwd` = lab-05 and `use_worktree: false` still began in c1a1bb (first `cwd` in their transcripts), as did the PR Self Review session. After the planner's write hook failed, the main session saved the plan text itself with the user's permission, against the /sdd rule. A `pnpm typecheck` without `pnpm_config_verify_deps_before_run=false` rewrote `client/pnpm-lock.yaml` (restored).
- Duplicated: 90 Bash calls in session 44c5f4a7, mostly setup and verify runs.
- Missed: no check of the session start folder, installed packages, or `agent-browser` before stage 4; the install question waited 49.7 min and blocked waves B-F; the spec stayed `Status: approved` in the commit although AC-38 passed the next day.

### #1 spec-creator - spec
- Went well: one agent for the whole stage, blocking questions and research requests first, 1h cache (131,655 1h writes, no 5m).
- Hard: its only Write failed: the hook command pointed at the c1a1bb checkout, which had no `.claude/hooks/`; the main session wrote `spec.md` and then made about 21 edits to it itself.
- Duplicated: read 29 files, 18 of them also read by researchers in parallel.
- Missed: nothing in scope; the editing question changed direction late (see Cross-agent).

### #2-#6 researcher - R1..R7 and upstream editing
- Went well: four launched in parallel; 357,380 input in total; short answers that went straight into the run file and the plan.
- Hard: no data.
- Duplicated: server/INSIGHTS.md read by four researchers and the spec-creator.
- Missed: the upstream view-only decision (#6) was asked for only after the user had answered the editing question twice.

### #8 implementation-planner - plan
- Went well: 12 tasks in 6 dependency waves with disjoint files; no blocking questions; two useful proposals (trusted sentence, case-insensitive delimiter escape) the user took.
- Hard: 3 hook refusals (Bash guard twice, write guard once) because `$CLAUDE_PROJECT_DIR` was c1a1bb; returned the plan as text. 4 reads of paths that do not exist.
- Duplicated: 103 Read calls over 100 files, 1.87M input, after the spec-creator and 5 researchers had covered most of the same code.
- Missed: no setup step for a fresh worktree (`node_modules`, `agent-browser`) in the plan.

### #9-#20 implementer - T1..T12
- Went well: every task `done`; RED by assertion for most criteria, mutation RED stated where a test passed first; checks rerun for GREEN; useful risk notes (escape format T9 must mirror, cache invalidation gap, 409 untested).
- Hard: T1 and T2 ran without `node_modules` (temporary symlinks, a mirror copy, an auto-install that left `server/pnpm-workspace.yaml`). T12 had 4 Write refusals from the app's worktree guard and then wrote `scripts/e2e.sh`, `.github/workflows/e2e-web.yml` and the flows through Bash; a later session (#26) spent 473k input to explain this to the user.
- Duplicated: plan.md read 31 times by 12 participants; server/INSIGHTS.md, server/AGENTS.md, onion-architecture SKILL.md each by 6-7 implementers (expected instruction reads).
- Missed: across all implementers about 200 file edits went through Bash (python, heredoc, `sed -i`) against 17 Edit and 48 Write calls, so the app guard saw only a few writes; T10 noted the agent-side cache gap but left it, and it came back as PR Self Review C-W1.

### #21 reviewer - review and three reruns
- Went well: one report covering architecture, AC-1..AC-37 and security; found a real blocker (quadratic tokenizer, measured 49 s at 40k letters) and a pool deadlock; no false positives reported.
- Hard: 2.63M input, the second most expensive single agent; 3 reruns.
- Duplicated: no data beyond expected reads of plan and spec.
- Missed: the S1 fix took three rounds of partial bounds (safe slices, bytes/128 pre-check, slice-count lower bound) and PR Self Review still timed a 1.99 MB file at 5.8 s (S-W1); the raw-jsonb parse in run.repo (S-W2) and the agent-hook invalidation (C-W1) were not found.

### #22-#23 implementer - review fixes S1/S6/N1 and A2
- Went well: RED by assertion or time budget; A2 added a consistency integration test with 3 mutation REDs.
- Hard: S1 needed a second message for N1 (special tokens broke the tokenizer for the whole process).
- Duplicated: no data.
- Missed: no worst-case timing test on the final bound.

### #24 doc-writer - docs
- Went well: 3 minutes, Sonnet, all owning READMEs, TESTING.md and INSIGHTS updated; Mermaid parsed.
- Hard: one call to a tool named `bash` (wrong case).
- Duplicated: read 29 files already read by implementers.
- Missed: a client INSIGHTS line claimed `agents.ts` invalidated project-context lists (false, PR Self Review C-W1); root INSIGHTS cited the gitignored run file and the throwaway worktree name.

### #25 main - AC-38 manual check
- Went well: clear plan with the user (4 short questions, 7 min of waiting), paid run approved first, finding cited the attached document; result recorded with screenshots.
- Hard: Edit of the run file refused by the app's worktree guard; a Bash write of the same file was then denied by the auto mode classifier; the result went to a side-session note and the parent copied it.
- Duplicated: no data.
- Missed: nothing in scope.

### #27-#31 main and general-purpose - PR Self Review, fixes, commit
- Went well: three module reviewers in parallel; result `Passed`; 4 warnings fixed by a session correctly started in lab-05 (#31) and re-verified 13/13 before the commit.
- Hard: the review session itself started in c1a1bb, so it could not write the fixes and had to start another session.
- Duplicated: two reviewer agents first failed on `git diff` with an empty external diff setting.
- Missed: browser e2e not rerun after the fixes (stated in the report).

## Cross-agent

- Duplicated information: plan.md (31 reads, 12 participants) and spec.md (13 reads, 10 participants) are the brief and are expected. server/src/adapters/git/simple-git.ts was read 15 times by 6 participants and the tokenizer adapter 8 times by 4; their key facts (shallow clone, `readFilesAt`, `fetchPullHead`, tokenizer cost) were in research R1 and R5 of the run file but not in the plan's task text.
- Handoff gaps: the start-folder problem was known after the spec stage (user question "Сессия" at 16:41 and the run file note) but the next session was again started by `start_session` from the worktree session and landed in c1a1bb. Fix scope stayed narrow: S5 fixed skill hooks only, the same gap in agent hooks came back in PR Self Review; S1 was fixed by successive partial bounds without a worst-case timing test.
- Avoidable user questions: the install question (49.7 min wait) and the `agent-browser` question could have been settled at intake. The editing question took three rounds (16:22, 16:27, 16:41) and was reversed after the user said they did not follow it; the upstream view-only answer came from a researcher only at 17:04.

## Trend

First ledger for /sdd; no earlier proposals to check. Baseline for the next run:
33.6M Input-equivalent, 1.32M Output, 29 subagents, review loop 3/3, 8 hook refusals.

## Proposals

| ID | Target | Change | Evidence | Expected effect | Cost | Status |
| --- | --- | --- | --- | --- | --- | --- |
| R1 | /sdd skill stage 1 (+ small script) | At intake, check that the session started in the checkout it will change (first `cwd` of its own transcript equals `git rev-parse --show-toplevel`) and that `.claude/hooks/*-guard.mjs` exist there. On a mismatch, stop and ask the user to open a new session in that checkout from the app; never continue through `start_session` from a worktree session. | 4 of 5 follow-up sessions started in c1a1bb despite `cwd` = lab-05; 8 hook refusals; plan saved by the main session | 0 hook refusals caused by the start folder; plan written by the planner | medium | applied: `scripts/sdd-preflight.mjs`, `scripts/sdd-preflight.test.mjs`, `.claude/skills/sdd/SKILL.md` (stage 1), `.claude/skills/README.md`, `TESTING.md` |
| R2 | /sdd skill stages 1 and 3 | Before Gate 2, check `node_modules` of every package the plan touches and `agent-browser` when the plan has browser flows; ask the install question together with Gate 2. | Install question waited 49.7 min and stalled waves B-F; T12 blocked on `agent-browser`; T1/T2 worked around missing packages | No setup question after Gate 2 | small | applied: `.claude/skills/sdd/SKILL.md` (stage 3 step 5, `--packages` and `--tools` of `scripts/sdd-preflight.mjs`) |
| R3 | implementer, doc-writer, test-writer (both formats) | If a hook or permission refuses a Write or Edit, do not write that file another way (shell redirect, heredoc, `sed -i`, script, copy); stop with `blocked` and name the path and the refusal. | T12 wrote 4 refused files through Bash; a separate session (473k input) was needed to review it; the auto mode classifier denied the same move in the AC-38 session | No writes around a refusal | small | applied: `.claude/agents/{implementer,doc-writer,test-writer}.md`, `.codex/agents/{implementer,doc-writer,test-writer}.toml` |
| R4 | reviewer and implementer (both formats) | For a performance or denial-of-service finding, the reviewer names the worst-case input and a time or size budget; the fix adds a test that runs that input within the budget. | S1 took three rounds of partial bounds; PR Self Review then timed 5.8 s on a 1.99 MB file (S-W1) | Performance findings closed in one round and not reopened by PR Self Review | small | applied: `.claude/agents/reviewer.md`, `.codex/agents/reviewer.toml` (finding format), `.claude/agents/implementer.md`, `.codex/agents/implementer.toml` (fix step 5) |
| R5 | implementer (both formats) | When fixing a review finding, search for the same pattern at sibling call sites; fix those inside the task's scope and list the rest as `Sibling gaps` in the report. | S5 fixed skill hooks only; the same gap in agent hooks became PR Self Review C-W1; T10 and the S5 fix both noted adjacent gaps as out of scope | Fewer PR Self Review warnings after the loop | small | applied: `.claude/agents/implementer.md`, `.codex/agents/implementer.toml` (fix step 5 and report) |
| R6 | /sdd skill stage 2 | When a researcher finds an earlier implementation of the feature, ask it for that implementation's answer to each open question before the user is asked, and offer that answer as the default. | Editing question took 3 rounds (20 min wait in the last) and was reversed; the upstream view-only answer arrived afterwards; about 21 spec edits followed | Fewer spec question rounds and rewrites | small | applied: `.claude/skills/sdd/SKILL.md` (stage 2 step 2) |
| R7 | /sdd skill stages 7 and 9 | When the only open criteria are manual, record them; when the user reports them passed, have `doc-writer` set the spec to `implemented` before the commit. | AC-38 passed on 2026-12-07; the committed spec still says `Status: approved` | Spec status matches the verified state | small | applied: `.claude/skills/sdd/SKILL.md` (stage 7 step 2, stage 9 step 4) |

## Data gaps

- Codex: not used in this run.
- Main session bb2d9fbc spans 28h37m and includes work after the run (starting other sessions); its tokens are not split by stage.
- Agent durations with follow-ups (T5, T6, T10, reviewer) include idle time; active time is not available.
- Shell reads come from a heuristic, so duplicate-read counts are a lower bound.
- Why the app's worktree guard refused only the T12 writes and the AC-38 and PR Self Review edits, while about 200 Bash edits and some Write calls by other implementers went through: no data.
- Token cost in money: not computed; models have different prices.
