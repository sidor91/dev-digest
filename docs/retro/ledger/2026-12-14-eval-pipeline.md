# Workflow retro: eval-pipeline

- Date: 2026-12-14
- Workflow: /sdd
- Session: 78ea82ee-ef5a-4b05-aac3-be95a83d95b8; mode: deep (run from a forked side session)
- Branch: feature/lab-and-homework-06; run file: .scratch/eval-pipeline/sdd-run.md

## Summary
The run delivered the L06 eval pipeline, the push test gate and the onion-architecture skill eval: 3 specs, 1 ADR, 20 plan tasks, 3 review rounds and docs, in 37 commits, with every automated check green; manual criteria (M1-M3) stay open. It cost 54.2M input-equivalent and 2.32M output, 2.8x the previous run (19.6M). The main driver is scope: 105 acceptance criteria over 20 tasks (the user took the mandatory part, all four extra tasks and three design extras), so 34 implementers ran. Within that, the largest avoidable cost is large shared documents (a 51 KB spec, a 49 KB plan, a 61 KB server INSIGHTS) loaded into most implementer contexts and then re-read from cache on every turn, and review rounds 2-3 spent on SUGGESTION-level items.

## Metrics
| Metric | Value | Previous run |
| --- | --- | --- |
| Subagents (by role) | 47: implementer 34 (Opus 22, Sonnet 12; 20 plan tasks + 14 fix or follow-up), reviewer 4, fork 3 (reviewer split), researcher 3, spec-creator 1, implementation-planner 1, doc-writer 1; plus 1 main session | 24 (implementer 17, reviewer 4, others 1 each) |
| Input-equivalent / Output, total | 54,178,309 / 2,319,973 (cache reads 97.1% of all tokens) | 19,564,478 / 782,566 |
| Most expensive role | implementer: 32,884,675 / 1,686,163 (61% of input); plan tasks about 25.8M, review fixes about 7.1M; single participant: main 11,080,064; single subagent: T6 implementer 2,370,121 | implementer 8,951,081 (46%) |
| Session span | 2026-12-13 19:06 to 2026-12-14 13:42 UTC (18h36m), including an overnight wait of about 6h48m on the T19 key decision | 4h39m |
| Follow-up messages | 10 (spec-creator 4, implementation-planner 1, T5 1, T6 1, T19 1, round-1 server fixer 1, N-6 fixer 1) | 7 |
| Verify / review loops | 0/3 (all verify runs passed) / 3/3 | 0/3 / 3/3 |
| Failed tool calls (hook/permission/command/other) | 5 / 0 / 10 / 3 | 4 / 1 / 6 / 6 |
| Files read by 3+ participants | 25 listed (184 more read by 2+) | 25 |
| User questions | 22 AskUserQuestion calls (setup 3, spec 8, Gate 1 1, plan 3, Gate 2 1, implementation decisions 4, Gate 3 4) | 13 |

## Timeline
| # | Start (UTC) | Role | Model | Task | Duration | Input-equivalent | Output | Follow-ups |
| --- | --- | --- | --- | --- | --- | ---: | ---: | ---: |
| 0 | 19:06 | main | claude-opus-5-5 | orchestration | 1116m | 11,080,064 | 188,912 | - |
| 1 | 19:11 | spec-creator | claude-opus-5-5 | Draft Eval Pipeline spec | 98m | 2,682,914 | 148,237 | 4 |
| 2 | 19:15 | researcher | claude-sonnet-5-5 | R1: which L02 skill is the user's | 1m | 78,042 | 7,206 | 0 |
| 3 | 19:15 | researcher | claude-sonnet-5-5 | R2: template push-gate hook examples | 2m | 133,352 | 9,208 | 0 |
| 4 | 19:15 | researcher | claude-sonnet-5-5 | R3: review cost and verify time | 1m | 50,702 | 5,478 | 0 |
| 5 | 20:49 | implementation-planner | claude-opus-5-5 | Plan eval pipeline work | 17m | 1,670,282 | 64,666 | 1 |
| 6 | 21:07 | implementer | opus | Implement plan task T1 | 8m | 899,871 | 44,399 | 0 |
| 7 | 21:07 | implementer | opus | Implement plan task T2 | 24m | 1,287,588 | 115,561 | 0 |
| 8 | 21:15 | implementer | opus | Implement plan task T4 | 11m | 1,125,934 | 55,339 | 0 |
| 9 | 21:26 | implementer | opus | Implement plan task T5 | 16m | 1,121,175 | 50,740 | 1 |
| 10 | 21:32 | implementer | opus | Implement plan task T3 | 6m | 439,880 | 30,002 | 0 |
| 11 | 21:42 | implementer | opus | Implement plan task T6 | 21m | 2,370,121 | 104,207 | 1 |
| 12 | 22:03 | implementer | opus | Implement plan task T7 | 12m | 1,439,116 | 67,786 | 0 |
| 13 | 22:03 | implementer | opus | Implement plan task T8 | 9m | 906,835 | 41,964 | 0 |
| 14 | 22:16 | implementer | opus | Implement plan task T9 | 20m | 2,097,051 | 108,730 | 0 |
| 15 | 22:37 | implementer | opus | Implement plan task T10 | 13m | 1,144,956 | 69,477 | 0 |
| 16 | 22:49 | implementer | opus | Implement plan task T11 | 13m | 1,014,023 | 80,339 | 0 |
| 17 | 23:02 | implementer | opus | Implement plan task T12 | 9m | 974,790 | 43,670 | 0 |
| 18 | 23:04 | implementer | sonnet | Cap dashboard recent runs at 10 | 2m | 221,587 | 5,684 | 0 |
| 19 | 23:12 | implementer | opus | Implement plan task T13 | 16m | 1,222,546 | 67,989 | 0 |
| 20 | 23:28 | implementer | opus | Implement plan task T14 | 19m | 1,903,498 | 117,217 | 0 |
| 21 | 23:47 | implementer | opus | Implement plan task T15 | 6m | 658,005 | 32,240 | 0 |
| 22 | 23:47 | implementer | opus | Implement plan task T16 | 13m | 1,205,395 | 76,484 | 0 |
| 23 | 00:00 | implementer | opus | Implement plan task T17 | 13m | 1,386,003 | 78,901 | 0 |
| 24 | 00:13 | implementer | opus | Implement plan task T18 | 18m | 1,982,559 | 104,056 | 0 |
| 25 | 00:32 | implementer | opus | Implement plan task T19 | 409m | 1,571,105 | 55,594 | 1 |
| 26 | 00:32 | implementer | opus | Implement plan task T20 | 9m | 852,878 | 52,758 | 0 |
| 27 | 07:26 | fork | inherit | Review push gate and skill eval | 5m | 644,452 | 30,687 | 0 |
| 28 | 07:26 | reviewer | claude-opus-5-5 | Review eval pipeline change | 11m | 500,892 | 24,352 | 0 |
| 29 | 07:26 | fork | inherit | Review server eval module | 9m | 1,630,890 | 62,318 | 0 |
| 30 | 07:26 | fork | inherit | Review client eval UI | 7m | 1,535,886 | 41,640 | 0 |
| 31 | 08:23 | implementer | opus | Fix review round 1 server items | 13m | 1,638,295 | 55,700 | 1 |
| 32 | 08:23 | implementer | sonnet | Fix push gate review items | 4m | 241,979 | 14,285 | 0 |
| 33 | 08:23 | implementer | opus | Fix skill eval cases before M2 | 4m | 422,873 | 25,449 | 0 |
| 34 | 08:23 | implementer | opus | Fix shared eval UI review items | 9m | 1,179,138 | 54,437 | 0 |
| 35 | 08:23 | implementer | sonnet | Tighten e2e eval flow assertions | 1m | 197,976 | 8,518 | 0 |
| 36 | 08:37 | implementer | opus | Fix agent tab and dashboard UI items | 12m | 1,980,432 | 70,228 | 0 |
| 37 | 08:52 | reviewer | claude-opus-5-5 | Re-review round 1 fixes | 4m | 875,744 | 25,991 | 0 |
| 38 | 09:52 | implementer | opus | Fix seed marker and test title | 5m | 375,321 | 16,179 | 0 |
| 39 | 09:52 | implementer | sonnet | Push gate sudo/timeout wrappers | 2m | 185,720 | 8,608 | 0 |
| 40 | 09:52 | implementer | sonnet | Agent dashboard small UI fixes | 4m | 291,794 | 13,042 | 1 |
| 41 | 09:52 | implementer | sonnet | Mark binary eval fixture diffable | 1m | 103,948 | 2,394 | 0 |
| 42 | 09:59 | reviewer | claude-opus-5-5 | Re-review round 2 fixes | 2m | 308,768 | 14,045 | 0 |
| 43 | 10:34 | implementer | sonnet | Push gate more wrappers | 3m | 128,130 | 3,673 | 0 |
| 44 | 10:34 | implementer | sonnet | Require RunEvalButton cases props | 1m | 129,026 | 2,616 | 0 |
| 45 | 10:34 | implementer | sonnet | Test migration backfill run branch | 2m | 185,128 | 7,897 | 0 |
| 46 | 10:39 | reviewer | claude-opus-5-5 | Re-review round 3 fixes | 1m | 163,628 | 5,583 | 0 |
| 47 | 10:41 | doc-writer | claude-sonnet-5-5 | Update docs for eval pipeline | 4m | 723,891 | 28,980 | 0 |

## Per agent
### #0 main - orchestration
- Went well: all researcher requests ran in parallel; disjoint tasks ran in parallel (T1/T2, T7/T8, T15/T16, T19/T20, round-1 fixes in 5 parallel groups); every implementer report was checked and committed per task; a shared `client-notes.md` replaced re-reading the server for client tasks.
- Hard: 228 messages and about 81M cache-read tokens; every long implementer report (3-6k tokens each, 40+ reports) stayed in context for the rest of the run; 1h cache writes (1.47M, weighted x2).
- Duplicated: read the plan and ADR again during briefing although planner and spec-creator summaries existed.
- Missed: did not ask agents for short reports; did not stop to check scope against cost before Gate 1.

### #1 spec-creator - three specs and ADR-0001
- Went well: one blocking round with all questions and research requests; 3 drafts plus ADR; 4 follow-ups each carried a full round of user answers.
- Hard: 98 min and 2.68M for 105 criteria; the eval spec reached 51 KB.
- Duplicated: read 41 files, including the full INSIGHTS files of server, reviewer-core and root.
- Missed: no estimate of plan size or cost per scope option, so the user chose "all extras" without a cost signal.

### #2-#4 researchers
- Went well: 1-2 min each, 0.26M together; R1 found the user's L02 skills and that no remove-a-rule experiment was recorded; R2 found the hook contract and that the template had no hook scripts; R3 measured run cost and test time.
- Hard: no data. Duplicated: no data. Missed: no data.

### #5 implementation-planner
- Went well: 20 commit-sized tasks with owners, dependencies and a verification table; 3 non-blocking questions.
- Hard: 5 hook-blocked Bash calls; 60 files read.
- Duplicated: read all INSIGHTS files and several skills that implementers read again.
- Missed: tasks cite AC IDs but do not carry the AC text or the relevant INSIGHTS entries, so every implementer opened the full spec and INSIGHTS.

### #6-#26 implementers, plan tasks T1-T20 (and the cap fix #18)
- Went well: every task test-first with assertion-level RED; 0 hook or permission failures; several caught real issues on their own (Drizzle error leaking a case diff in T6, UUID guard in T7, git exporting GIT_DIR in T3, keys reaching e2e in T19).
- Hard: T6 (2.37M, 105 messages), T9 (2.10M), T18 (1.98M), T14 (1.90M); T19 waited 6h48m for the user.
- Duplicated: the eval spec (51 KB) was read 54 times by 23 participants; the plan (49 KB) 52 times by 26; server/INSIGHTS.md (61 KB) 44 times by 18; client/INSIGHTS.md 31 times by 14; unit-testing SKILL 27 times by 26. Each read stays in context and is re-read from cache on every later turn of that agent.
- Missed: no run-detail view (R-C1), errored counts and partial costs not shown, duplicated client rules (A-1..A-3) and a fail-open push gate parser (R-G1..R-G3) were found only by the reviewer.

### #27-#30 reviewer with three forks
- Went well: one report with 36 findings, file and line, production-path tests; security section concrete.
- Hard: the forks inherit the reviewer's context (fork 3.29M vs reviewer 0.50M).
- Duplicated: each fork read the spec, plan and run file again (66, 45 and 19 files read).
- Missed: no data.

### #31-#36, #38-#41, #43-#45 review fixers (13 agents, about 7.1M)
- Went well: grouped by files and run in parallel; Sonnet for small items; tests through the production path the finding named.
- Hard: round 1 server and client-tab fixers near 2M each.
- Duplicated: client fixers re-read the same INSIGHTS and client-notes.
- Missed: R-S2 needed a second round (N-1) because the first fix left the all-deleted case open.

### #37, #42, #46 re-reviewers
- Went well: scoped to the picked items and the round diff; 0.16-0.88M each.
- Hard: no data. Duplicated: no data.
- Missed: no data.

### #47 doc-writer
- Went well: 0.72M on Sonnet; 10 Mermaid diagrams validated; insight candidates applied from a prepared list.
- Hard: no data. Duplicated: read 45 files to re-verify the notes. Missed: no data.

## Cross-agent
- Duplicated information: the spec, the plan and the module INSIGHTS files are the bulk of most implementer contexts. Facts each task needed (its AC text, 5-10 relevant INSIGHTS entries, error shapes) would fit in a few KB of the task brief.
- Handoff gaps: implementer reports averaged 3-6k tokens of prose; the main session kept all of them in context. Agents asked the main session nothing it already knew (no data on wasted searches).
- Avoidable user questions: none clear; 22 questions were mostly scope choices; 3 were re-asked in plainer words after "explain simply".

## Trend
- Cost: 54.2M against 19.6M and 20.6M in the last two runs, mainly from scope (105 AC and 20 tasks against about 12 tasks before). Input-equivalent per plan task is about 1.3M, close to earlier runs (about 0.9-1.1M), so per-task efficiency did not improve.
- Applied earlier proposals: R8 (onboarding-generator, read only shared plan sections and the own task) is followed, yet the plan was still read 52 times because each implementer re-opens sections with shell reads; the bigger cost moved to the spec and INSIGHTS files, which R8 did not cover. R7 (fix briefs to new implementers, Sonnet for small) was followed and kept round-2/3 fixers at 0.10-0.38M each. R3 (per-stage commits) worked: 37 clean commits.

## Proposals
| ID | Target | Change | Evidence | Expected effect | Cost | Status |
| --- | --- | --- | --- | --- | --- | --- |
| R1 | /sdd skill stage 2 (intake and Gate 1) | Before Gate 1, show the user the criterion and task count of the drafted scope with a cost estimate per option (from past ledgers, about 1.2M input-equivalent per plan task), and recommend running optional extras as separate runs. | 105 AC, 20 tasks, 54.2M; user chose all extras without a cost signal | Smaller runs; cost visible before scope is fixed | small | deferred |
| R2 | implementation-planner (both formats) | Each task carries the full text of its acceptance criteria and the 3-10 INSIGHTS entries that apply to it (quoted with date), so implementers need not open the full spec or full INSIGHTS files. | spec read 54 times by 23 participants; server/INSIGHTS.md 44 times by 18; client/INSIGHTS.md 31 times | Fewer large documents in implementer contexts; lower cache reads per turn | medium | applied: `.claude/agents/implementation-planner.md`, `.codex/agents/implementation-planner.toml` (Build the plan step 5) |
| R3 | implementer (both formats) and engineering-insights skill | An implementer reads the spec and module INSIGHTS only for what its task section points to (grep by heading or AC ID); "read in full" applies only right before writing a new entry. | same as R2; implementer 61% of input | Same as R2 | small | applied: `.claude/agents/implementer.md`, `.codex/agents/implementer.toml` (step 1), `.claude/skills/engineering-insights/SKILL.md` (step 1 exception) |
| R4 | implementer and reviewer (both formats), /sdd stage 4 | Cap the returned report at about 40 lines (status, files, one RED/GREEN line per criterion, decisions, risks); put long evidence into `.scratch/<slug>/reports/<task>.md`. | main 11.1M with 81M cache reads; 40+ reports of 3-6k tokens kept in context | Lower main-session cost | small | applied: `.claude/agents/implementer.md`, `.codex/agents/implementer.toml` (report length, evidence file), `.claude/agents/reviewer.md`, `.codex/agents/reviewer.toml` (concise return) |
| R5 | /sdd skill stage 6 | Gate 3 defaults to WARNING and higher; SUGGESTION items are listed as deferred unless the user asks; after round 2, only items that block an acceptance criterion are offered. | rounds 2-3 (N-2..N-6, W-1, B-1, M-1) were SUGGESTION-level, about 2.0M with re-reviews | Fewer review rounds | small | applied: `.claude/skills/sdd/SKILL.md` (stage 6 step 2) |
| R6 | reviewer (both formats) | When splitting a large review, launch fresh `Explore` or reviewer-scoped agents with a narrow brief instead of forks that inherit the reviewer's context. | 3 forks 3.29M against reviewer 0.50M | Cheaper large reviews | small | deferred |
| R7 | /sdd skill (Run file, stages 4-9) | After Gate 2 the main session may continue in a new session from the run file (resume rule already exists); recommend it when the main context passes a size threshold or after an overnight wait. | main 18h36m span, 228 messages, 1h cache writes | Lower main-session cache reads | small | applied: `.claude/skills/sdd/SKILL.md` (Run file, resume after Gate 2) |

## Data gaps
- Exact share of each document in each agent's context is not measured; read counts are a lower bound (shell reads by heuristic).
- User wait times per gate are not split out except the T19 overnight wait.
- Follow-up reasons come from the run file, not from transcripts.
