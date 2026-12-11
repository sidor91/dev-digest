# Workflow retro: onboarding-generator

- Date: 2026-12-08
- Workflow: /sdd
- Session: c4dfbe4b-eda0-43ea-a6da-c1579e64a5d4; mode: deep
- Branch: feature/lab-and-homework-05 (commits 9b9e89c..2333e53, not pushed); run file: .scratch/onboarding-generator/sdd-run.md

## Summary

The run shipped the Onboarding Generator in one session of about 2h54m: spec
with 53 criteria, 11 plan tasks, 101 files, all criteria met after review round 3,
every `scripts/verify.sh` run passed, e2e 12/12. It cost 20.6M Input-equivalent and
0.82M Output tokens, 39% less input than the previous /sdd run, mostly from Sonnet
implementers on 7 of 11 tasks and fewer agents. The main lesson: the review loop
again used 3 of 3 rounds because two round-1 fixes (P1 un-aborted model call,
P12 close-hook order) passed tests that used a stub and a test-only app setup
that did not behave like production; T7 had already named the P1 risk in its own
report before review.

## Metrics

| Metric | Value | Previous run |
| --- | --- | --- |
| Subagents (by role) | 19: implementer 11 (Sonnet 7, Opus 4), researcher 4, spec-creator 1, implementation-planner 1, reviewer 1, doc-writer 1; plus 1 main session | 29 subagents, 6 main sessions |
| Input-equivalent / Output, total | 20,609,396 / 823,896 (cache reads 95.9% of all tokens) | 33,581,399 / 1,322,823 |
| Most expensive role | implementer: 10,009,200 / 430,951 (49% of input); single agent: T7 implementer 3,090,122 | implementer 13,703,061 (41%) |
| Session span | 2026-12-07 20:34 to 23:28 UTC (about 2h54m) to the docs commit | 6 sessions over about 24h |
| Follow-up messages | 20 (spec-creator 4, implementation-planner 1, T4 1, T5 1, T6 2, T7 4, T9 1, T10 1, T11 2, reviewer 3) | 14 |
| Verify / review loops | 0/3 (5 verify runs, all passed) / 3/3 | 0/3 / 3/3 |
| Failed tool calls (hook/permission/command/other) | 2 / 1 / 7 / 2 | 8 / 1 / 32 / 9 |
| Files read by 3+ participants | 24 listed (plus 83 more read by 2+) | 25 |
| User questions | 11 AskUserQuestion rounds (6 spec, 1 Gate 2, 1 T5 decision, 3 Gate 3); waits about 62 min in all, Gate 3 round 1 28 min and round 2 19 min | 16; waits 55m, 71m, 7m |

## Timeline

Times are UTC on 2026-12-07. Durations of agents that received follow-ups
include idle time between messages.

| # | Start | Role | Model | Task | Duration | Input-equivalent | Output | Follow-ups |
| ---: | --- | --- | --- | --- | --- | ---: | ---: | ---: |
| 0 | 20:34 | main | opus | Orchestration, gates, verify, commits | about 2h54m | 4,728,612 | 117,428 | - |
| 1 | 20:35 | researcher | sonnet | Existing onboarding scaffolding | 1m24s | 154,063 | 11,658 | 0 |
| 2 | 20:35 | spec-creator | opus | Spec for Onboarding Generator | 28m20s | 775,993 | 82,842 | 4 |
| 3 | 20:38 | researcher | sonnet | LLM pattern, facts, language (R2-R4) | 55s | 82,584 | 7,477 | 0 |
| 4 | 20:38 | researcher | sonnet | File links and renderers (R6-R7) | 38s | 63,633 | 5,626 | 0 |
| 5 | 20:38 | researcher | sonnet | What the repo index returns (R5) | 32s | 39,541 | 3,770 | 0 |
| 6 | 21:04 | implementation-planner | opus | Plan T1..T11 | 13m24s | 1,786,598 | 80,072 | 1 |
| 7 | 21:18 | implementer | sonnet | T1 tour contract | 2m1s | 179,827 | 7,293 | 0 |
| 8 | 21:20 | implementer | sonnet | T2 tour storage and seed | 2m24s | 312,939 | 15,189 | 0 |
| 9 | 21:20 | implementer | sonnet | T3 repo-intel reads | 1m30s | 223,720 | 9,826 | 0 |
| 10 | 21:20 | implementer | opus | T4 domain rules (+ P2) | 1h18m | 834,738 | 39,852 | 1 |
| 11 | 21:23 | implementer | sonnet | T8 nav, hooks, route | 3m44s | 399,596 | 22,358 | 0 |
| 12 | 21:25 | implementer | opus | T5 run steps and TODOs (+ P5) | 1h14m | 1,032,777 | 54,833 | 1 |
| 13 | 21:26 | implementer | sonnet | T9 page states and header (+ P6) | 1h13m | 883,124 | 45,495 | 1 |
| 14 | 21:33 | implementer | opus | T6 infrastructure (+ P4) | 1h8m | 1,833,478 | 72,884 | 2 |
| 15 | 21:33 | implementer | sonnet | T10 section cards (+ P8-P10) | 1h6m | 623,317 | 35,225 | 1 |
| 16 | 21:43 | implementer | opus | T7 service and routes (+ P1, P12, P3, A1, IT tests; rounds 2-3) | 1h38m | 3,090,122 | 110,919 | 4 |
| 17 | 21:51 | implementer | sonnet | T11 e2e flow (+ seeded content) | 54m49s | 595,561 | 17,077 | 2 |
| 18 | 22:02 | reviewer | opus | Review and 3 re-reviews | 1h20m | 2,736,626 | 65,857 | 3 |
| 19 | 23:24 | doc-writer | sonnet | Docs, INSIGHTS, spec implemented | 2m5s | 232,547 | 18,215 | 0 |

## Per agent

### #0 main - orchestration
- Went well: preflight from the last retro held: the session started in the lab-05 worktree and no write hook failed on the start folder; the setup question went with Gate 2 and none came later; up to six implementers ran in parallel with disjoint files; every verify run passed; the run file stayed complete.
- Hard: the user asked to commit each stage, against the skill's single final commit; the main session made 21 commits by hand. `npx @mermaid-js/mermaid-cli` for the spec's diagrams was denied by the auto mode classifier. Stale user processes on ports 3100/3101 pushed e2e onto alternate ports (left untouched).
- Duplicated: no data beyond expected reads of plan and spec.
- Missed: T7's report named "provider call not aborted on close" as a risk at about 21:43-22:00; it was not acted on before review and became P1 (major) and P12.

### #1, #3-#5 researcher - scaffolding and R2-R7
- Went well: four agents, 340k input in all, each under 90 s; found prior art 65af858, which the user settled as "ideas only" in the second question round; the R5 probe showed entry points rank low, which shaped the reading-path rule.
- Hard: one shell command exited 1 (a `cat` of a missing file in a chain).
- Duplicated: repo-intel service, prompt and conventions files later read again by the planner, T6 and T7.
- Missed: nothing in scope.

### #2 spec-creator - spec
- Went well: wrote and edited the spec itself (Write 2, Edit 6) under its hook; 1h cache (188,745 1h writes, no 5m); 53 EARS criteria, Gate 1 passed in one round.
- Hard: 4 follow-ups, one per question round; 6 question rounds before Gate 1 (waits about 13 min in all).
- Duplicated: read 22 files, many also read by the researchers in parallel.
- Missed: AC-48 wording on equal-rank order needed a decision during T5 (user chose grouped by path).

### #6 implementation-planner - plan
- Went well: 11 tasks with disjoint files, mixed-model proposal (Opus T4-T7, Sonnet the rest) the user took; six requirement questions answered in one round; wrote the plan itself.
- Hard: 2 refusals by its Bash guard (`git -C <path>`, a grep with `\|`); 74 Reads over 90 files, 1.79M input.
- Duplicated: read most files the spec-creator and researchers had read.
- Missed: no data.

### #7-#17 implementer - T1..T11
- Went well: every task `done`; Sonnet tasks T1-T3 and T8 took 1.5-4 minutes and 180k-400k input each; T9-T10 stayed on Sonnet; RED by assertion for nearly every criterion (T2 had one setup-only RED); T9 found and fixed a real double POST.
- Hard: T7 took 3.09M input and 4 follow-ups: its round-1 fixes for P1 and P12 passed tests but not production (P1 test used a stub that never settles, while the OpenAI and Anthropic adapters settle at their own deadline and leave the SDK request running; P12 test built the app with an external DB handle, so no pool-close hook ran). The round-2 fix (`maxRetries: 0`) then dropped SDK connection retries for intent classification, fixed in round 3. T11 got its RED by `git checkout a55390b^ -- client` in the shared checkout while other agents worked; the main session had to tell it not to do that for the next RED. T9 hit a safety-check denial on an `rm`; T11 a blocked `sleep`.
- Duplicated: plan.md read 23 times by 12 participants; INSIGHTS files read by 10-12 participants (expected instruction reads).
- Missed: T7 reported the P1 risk instead of fixing it; round-1 fix tests did not exercise the production adapter or app wiring.

### #18 reviewer - review and three re-reviews
- Went well: no false positives; for each still-open fix it explained why the test passed and named the test to add; read the Fastify and avvio sources to settle the close order; rounds 2 and 3 were scoped to one commit each (`git show 2da5fe6`, `git show 7efcb9a`) and ran no commands.
- Hard: 2.74M input, the most expensive single agent after T7.
- Duplicated: no data.
- Missed: the round-2 side effect on intent classification came from its own round-1 fix suggestion (`maxRetries: 0`); it found it one round later.

### #19 doc-writer - docs
- Went well: 2 minutes on Sonnet; set the spec to `implemented` with dated clarifications (previous R7 worked); READMEs, TESTING, GLOSSARY and INSIGHTS updated.
- Hard: validated Mermaid with an ad-hoc `mermaid.parse` and jsdom script because the CLI route is blocked.
- Duplicated: read 19 files already read by implementers.
- Missed: no data.

## Cross-agent

- Duplicated information: server/src/platform/prompt.ts, platform/prompts.ts, conventions composition and use case, settings/feature-models.ts each read by a researcher, the planner and T6/T7 (5-7 participants). The LLM pattern (`resolveFeatureModel` + `completeStructured`) was in the R2-R4 research but the implementers looked it up again. Same pattern as the previous run.
- Handoff gaps: T7's own risk note (provider call not aborted) reached the reviewer only as a new finding. `pnpm_config_verify_deps_before_run=false` appears in 13 of 20 transcripts but in no repository doc; the main session passed it in every brief. No agent knew a working Mermaid check, so the main session tried `npx` (denied) and the doc-writer wrote one.
- Avoidable user questions: none found. Gate 3 rounds 1 and 2 had the longest waits (28 and 19 min); round 2 existed only because round-1 fixes did not hold.

## Trend

Against 2026-12-07 project-context-folder: Input-equivalent 33.6M to 20.6M (-39%),
Output 1.32M to 0.82M (-38%), subagents 29 to 19, main sessions 6 to 1, hook
refusals 8 to 2, failed calls 50 to 12; review loop still 3/3.

Earlier proposals:
- R1 (start-folder preflight): applied; 0 refusals caused by the start folder, the planner and spec-creator wrote their own files. Worked.
- R2 (setup check with Gate 2): applied; no setup question after Gate 2, no install wait. Worked.
- R3 (no writes around refusals): applied; no Write or Edit refusals this run, so not tested.
- R4 (worst-case test for performance findings): applied; no performance findings this run. The same weakness showed up for lifecycle findings (P1, P12), see R1 below.
- R5 (sibling gaps on fixes): applied; the round-2 fix still broke a sibling caller (intent classification) of the shared adapters, found by the reviewer, not the implementer. Partly worked.
- R6 (prior art answers first): applied; prior art found at once and settled in the second question round; spec edits by the main session dropped from about 21 to 0.
- R7 (spec `implemented` before commit): applied; doc-writer set it in 2333e53. Worked.

## Proposals

| ID | Target | Change | Evidence | Expected effect | Cost | Status |
| --- | --- | --- | --- | --- | --- | --- |
| R1 | reviewer and implementer (both formats) | For a timeout, cancellation, shutdown or concurrency finding, the reviewer names the production path a test must go through (the real adapter with a stubbed transport, the app built the way production builds it); the implementer's fix test goes through that path, not a stub of the component that has the bug. | P1 and P12 round-1 fixes passed tests that used a never-settling stub and an app without its own pool; reviewer round 1 explained "why the tests pass"; cost round 2 (19 min user wait, T7 follow-up, re-review) | Lifecycle findings fixed in one round | small | applied: `.claude/agents/reviewer.md`, `.codex/agents/reviewer.toml` (finding format), `.claude/agents/implementer.md`, `.codex/agents/implementer.toml` (fix step 5) |
| R2 | implementer (both formats) | A risk the implementer finds in its own task's code that breaks an acceptance criterion or non-functional requirement is a defect: fix it test-first before `done`, or stop with `blocked`; `Risks` keeps only what lies outside the task. | T7 listed "provider call not aborted on close" as a risk; it became P1 (major) and P12 and took all three review rounds | Fewer major findings that the implementer already knew | small | applied: `.claude/agents/implementer.md`, `.codex/agents/implementer.toml` (step 4 and report) |
| R3 | /sdd skill stages 1, 2, 4, 6, 7 and 9 | Make commits per stage the default: spec after Gate 1, one commit per task, one per review round, docs; stage 9 then commits only what is left. Ask at intake only if the user wants one final commit instead. | The user overrode the single final commit; 21 commits; re-review rounds 2 and 3 were scoped to one commit and ran no commands | No cadence override; narrower re-reviews | small | applied by the /sdd main session (the app guard blocked `.claude/` edits from the retro session): `.claude/skills/sdd/SKILL.md` (stages 1, 2, 4, 6, 7, 9 and the run file) |
| R4 | implementer (both formats) | Never check out other revisions of files into the shared checkout to get RED; use a temporary wrong expectation in the task's own test, or a separate temporary worktree. | T11 ran `git checkout a55390b^ -- client` in the shared checkout while T7 worked and verify was about to run; the main session had to correct it | No cross-task interference during RED | small | applied: `.claude/agents/implementer.md`, `.codex/agents/implementer.toml` (test-first step 2) |
| R5 | AGENTS.md (Local workflow) | Add one line: in a worktree, run pnpm with `pnpm_config_verify_deps_before_run=false` so pnpm does not reinstall or rewrite the lockfile. | Used in 13 of 20 transcripts, passed by hand in every brief; in the previous run a pnpm command without it rewrote client/pnpm-lock.yaml | Shorter briefs; no lockfile rewrites | small | applied: `AGENTS.md` (Local workflow) |
| R6 | doc-writer (both formats) | Name the Mermaid check: `mermaid.parse` with jsdom from client/node_modules; never `npx` a CLI. | `npx @mermaid-js/mermaid-cli` denied by the auto mode classifier in the main session; doc-writer built the parse check ad hoc | No blocked diagram checks | small | applied: `.claude/agents/doc-writer.md`, `.codex/agents/doc-writer.toml` (step 4) |
| R7 | /sdd stage 6, implementer and reviewer (both formats) | Review fixes go to a new implementer per item or group with a fix brief (finding, file and line, production path, task ID), on Sonnet when the cost to fix is small; each repeated review round goes to a new reviewer with only the earlier findings, the fix diff and the RED and GREEN evidence. Verify fixes still go to the task's implementer. | Agents resumed with follow-ups were the most expensive: T7 3,090,122 input-equivalent with 4 follow-ups, reviewer 2,736,626 with 3; 95.9% of all tokens were cache reads, so each follow-up rereads the whole history; Sonnet tasks without follow-ups took 180k-400k | Lower implementer and reviewer input in fix rounds; check in the next retro that re-review still catches fixes that do not hold (round 2 here did) | small | applied: `.claude/skills/sdd/SKILL.md` (stages 4 and 6), `.claude/agents/implementer.md`, `.codex/agents/implementer.toml` (step 5), `.claude/agents/reviewer.md`, `.codex/agents/reviewer.toml` (scope step 3) |
| R8 | implementer (both formats) | Read the plan's shared sections and the task's own section; read another task's section only when the task depends on it or names it. | plan.md (58 KB) read 23 times by 12 participants; tasks take about half of it | Smaller implementer context on every turn | small | applied: `.claude/agents/implementer.md`, `.codex/agents/implementer.toml` (step 1) |
| R9 | /sdd stages 2 and 3, implementation-planner (both formats) | The main session appends each researcher report to `.scratch/<slug>/research.md`; the planner starts from it and the spec and opens source files only to confirm what the plan names or for facts the notes do not settle. | implementation-planner 1,786,598 input-equivalent, 74 Reads over 90 files, most already read by the spec-creator and researchers | Lower planner input | small | applied: `.claude/skills/sdd/SKILL.md` (stages 2 and 3), `.claude/agents/implementation-planner.md`, `.codex/agents/implementation-planner.toml` |
| R10 | /sdd stage 2, spec-creator (both formats) | The spec-creator returns every blocking question it can see in one round, naming dependencies between them; the main session asks them all at once and sends all answers in one message. | 6 question rounds before Gate 1, 4 spec-creator follow-ups, each rereading its history (775,993 input-equivalent) | Fewer spec question rounds and follow-ups | small | applied: `.claude/skills/sdd/SKILL.md` (stage 2), `.claude/agents/spec-creator.md`, `.codex/agents/spec-creator.toml` |

## Data gaps

- Codex: not used in this run.
- Agent durations with follow-ups (T4-T7, T9-T11, reviewer) include idle time; active time is not available.
- Shell reads come from a heuristic, so duplicate-read counts are a lower bound.
- Main-session tokens are not split by stage; the session also includes the request to start this retro.
- PR Self Review has not run yet, so whether the review loop left gaps (the metric of the previous R5) is unknown.
- Token cost in money: not computed; models have different prices.
