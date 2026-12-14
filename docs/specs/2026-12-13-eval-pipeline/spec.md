# Spec: Eval pipeline for reviewer agents

Spec ID: SPEC-2026-12-13-eval-pipeline
Status: implemented
Supersedes: none

Related documents:
[ADR-0001](../../adr/0001-mechanical-eval-scoring.md) (mechanical scoring),
[SPEC-2026-12-13-push-test-gate](../2026-12-13-push-test-gate/spec.md),
[SPEC-2026-12-13-onion-architecture-skill-eval](../2026-12-13-onion-architecture-skill-eval/spec.md),
[verification note](verification.md) (manual sensitivity test, AC-70).

## Problem and why

A user who changes a reviewer agent's system prompt, model or attached skills
cannot tell whether the agent got better or worse. One review of one pull
request is an anecdote. The user's Accept and Dismiss decisions on findings
are already labels stored in Postgres, but nothing reuses them.

The eval pipeline turns those decisions, and diffs the user pastes by hand,
into eval cases tied to a file and a line range. The user runs an agent on a
frozen copy of its cases and its configuration, and DevDigest scores the
answers with code, without a model call
([ADR-0001](../../adr/0001-mechanical-eval-scoring.md)). Every run keeps its
model, agent version, dataset version, scoring rule version, trial count and
cost. The user can then:

- compare two runs and see which cases changed;
- see trends over time;
- make a compared configuration the agent's current one;
- see the latest runs of all agents on one dashboard.

### Terms used in this spec

- **Eval case**: a saved input (a unified diff and the pull request title
  and description) with expectations, owned by one agent.
- **Expectation**: either `must_find` or `must_not_flag`, each tied to a file
  and a line range. Lines are new-side line numbers of the diff.
  - `must_find`: the agent must report a problem that touches this file and
    line range.
  - `must_not_flag`: a report that touches this file and line range is a
    mistake.
- **Expect no findings**: a case flag meaning that any kept finding in the
  case is a mistake.
- **Eval run**: one execution of an agent's frozen case set under a frozen
  configuration, with 1 to 5 trials.
- **Case-trial**: one execution of one case inside a run. A run has
  `cases × trials` case-trials.
- **Kept and dropped findings**: the review engine keeps a finding whose
  range touches a hunk of its file and drops the rest
  (`reviewer-core/src/grounding.ts`, `groundFindings`). A dropped finding is
  an invalid citation.
- **Dataset version**: the identity of a run's frozen case set. It has two
  parts: a content fingerprint and a per-agent number. It is shown as, for
  example, `v3 · ds-1a2b3c`.
- **Scoring rule version**: the version of the match and metric rules of
  [ADR-0001](../../adr/0001-mechanical-eval-scoring.md) that scored a run,
  for example `file-line-overlap/1`.
- **Trial run**: a single execution of one case from the case editor or a
  case row. It is never stored.

## Goals / Non-goals

### Goals

- G-1: A user turns an accepted or dismissed finding into an eval case and
  checks it before anything is saved.
- G-2: A user creates, views, edits and deletes eval cases in a Case Editor.
  The editor takes a pasted diff, PR meta, expectations by file and line
  range, and an "Expect no findings" switch.
- G-3: A user runs an agent on a frozen copy of its cases and configuration,
  with 1 to 5 trials, after seeing the number of reviews and an estimated
  cost. Later edits do not change a run that has started.
- G-4: DevDigest scores every run without a model call: recall, precision,
  grounding pass rate, invalid citations and case-trials passed.
- G-5: Every run shows its model, agent version, dataset version, scoring
  rule version, trial count and cost. The user can list run history, compare
  two runs, see which cases changed, and make either compared configuration
  the agent's current one.
- G-6: An Eval Dashboard shows the latest runs and statuses of all agents.
  An agent dashboard has an agent picker, a period filter, a trends chart and
  "Run all agents".
- G-7: A fresh install has a seeded set of at least 8 cases, and a
  sensitivity test shows that the metrics react to prompt changes.
- G-8: A model-free eval check command proves the scoring rules, the frozen
  snapshot and the identity of the contract copies.

### Non-goals

- Matching findings to expectations with an AI judge, and any score for the
  quality of explanations ([ADR-0001](../../adr/0001-mechanical-eval-scoring.md)).
- Eval cases owned by skills, and the Evals tab of the Skill editor shown in
  design-07. The template's `skill` owner kind stays unused.
- Running an older agent version from the history (replay).
- Repository extras during eval runs: repository map, callers, project
  context documents, memory and Intent.
- The "Files" input tab (full file contents) and the "Run on save" switch of
  design-06, and the Learn and Reply to author buttons of design-01.
- Storing trial runs, or showing them in history, trends or comparison.
- Reproducing the exact diff an older review saw. DevDigest does not store
  it; a case built from a finding takes the file's diff at the pull request's
  current revision.
- Changing skill text on Promote. Skills are shared between agents.
- Running the case-trials of one run in parallel.
- Eval runs in CI, and eval results in the MCP server.

## User stories

- US-1: As an agent author, I want to turn an accepted or dismissed finding
  into an eval case and check it before saving, so that my real review
  decisions become regression cases.
- US-2: As an agent author, I want to paste a diff and set expectations by
  file and line range, so that incidents from other pull requests and edge
  cases the agent does not find yet enter the set.
- US-3: As an agent author, I want to run my agent on a frozen set of cases
  and know the cost first, so that a run measures the configuration I had
  when it started and does not surprise me.
- US-4: As an agent author, I want recall, precision, grounding pass rate,
  invalid citations and cases passed for each run, so that I can see what
  changed.
- US-5: As an agent author, I want every run to show its model, agent
  version, dataset version, trials and cost, and I want to compare two runs
  with their prompt diff and changed cases, so that I can tie a metric change
  to a configuration change.
- US-6: As an agent author, I want to make a compared configuration my
  agent's current one, so that I can keep the better version or roll back.
- US-7: As an agent author, I want a dashboard of the latest runs and statuses
  of all agents and a trends chart per agent, so that I notice regressions.
- US-8: As a DevDigest developer, I want a check command that proves the
  scoring and snapshot rules without a model, so that the pipeline itself
  does not regress.
- US-9: As a new user, I want a seeded demo case set, so that a fresh install
  shows the pipeline and supports the sensitivity test.

## Acceptance criteria (EARS)

### Cases from findings

- AC-1: WHILE a finding is neither accepted nor dismissed, the system shall
  show its "Turn into eval case" action disabled with the hint "Accept or
  dismiss this finding first". (Source: US-1. Verify: unit.)
- AC-2: WHEN the user chooses "Turn into eval case" on an accepted finding,
  the system shall open the case editor without saving anything. The editor
  shall be pre-filled with:
  - a name derived from the finding title;
  - the diff of the finding's file at the pull request's current revision;
  - the pull request title and description;
  - one `must_find` expectation with the finding's file, start line, end
    line, severity, category and title.

  (Source: US-1. Verify: integration.)
- AC-3: WHEN the user chooses "Turn into eval case" on a dismissed finding,
  the system shall open the case editor pre-filled as in AC-2 but with a
  `must_not_flag` expectation, and without saving anything.
  (Source: US-1. Verify: integration.)
- AC-4: WHEN the user closes a pre-filled case editor without choosing Save,
  the system shall store no eval case. (Source: US-1. Verify: unit.)
- AC-5: WHEN the user saves a case editor opened from a finding, the system
  shall store the case for the agent that produced the finding, with
  references to the source finding and its pull request.
  (Source: US-1. Verify: integration.)
- AC-6: IF the finding's file is not in the pull request's current diff, or
  the finding's line range touches no hunk of that file's diff, THEN the
  editor shall show a warning that names the file and lines, and shall keep
  Save disabled until every expectation's range touches a hunk of the case
  diff. (Source: US-1. Verify: unit.)
- AC-7: IF the agent that produced the finding no longer exists, THEN the
  system shall show "Turn into eval case" disabled with the hint "The agent
  that produced this finding was deleted". (Source: US-1. Verify: unit.)
- AC-8: IF no diff of the finding's file is available, because the
  repository is not cloned and no patch is stored for the file, THEN the
  system shall open the editor with an empty diff and the message "No diff is
  available for this file. Paste it to continue."
  (Source: US-1. Verify: integration.)
- AC-9: WHEN the user chooses "Turn into eval case" on a finding that is
  already the source of a saved case, the editor shall show the note "A case
  from this finding already exists" with a link to each such case, and shall
  still allow saving a new case. (Source: US-1. Verify: integration.)

### Case Editor

- AC-10: WHEN the user chooses "New eval case" in an agent's Evals tab, the
  system shall open an empty case editor. The editor shall have:
  - a name field;
  - a Diff input;
  - a PR meta input (title and description);
  - an expectation list in which each row has a kind (`must_find` or
    `must_not_flag`), a file chosen from the files in the diff, a start line
    and an end line;
  - an "Expect no findings" switch;
  - notes.

  (Source: US-2. Verify: unit.)
- AC-11: IF the Diff input cannot be parsed into at least one file with at
  least one hunk, THEN the editor shall show the parse error and disable Save
  and Run case. (Source: US-2. Verify: unit.)
- AC-12: IF a case to be saved has no expectation and "Expect no findings" is
  off, or has "Expect no findings" on together with any expectation, THEN the
  system shall reject the save with HTTP 422, and the editor shall show the
  reason. (Source: US-2. Verify: integration.)
- AC-13: IF an expectation has a start line below 1, an end line below its
  start line, a file that is not in the case diff, or a range that touches no
  hunk of that file, THEN the system shall reject the save with HTTP 422, and
  the editor shall mark that row with the reason.
  (Source: US-2. Verify: integration.)
- AC-14: IF a `must_find` expectation and a `must_not_flag` expectation of
  one case name the same file with overlapping ranges, THEN the system shall
  reject the save with HTTP 422 and name both rows.
  (Source: US-2. Verify: integration.)
- AC-15: IF another case of the same agent has the same name, compared
  without letter case, THEN the system shall reject the save with HTTP 409,
  and the editor shall show "A case with this name already exists for this
  agent". (Source: US-2. Verify: integration.)
- AC-16: WHEN the user selects an expectation row, the editor shall
  highlight that row's file and line range in the diff view.
  (Source: US-2. Verify: unit.)
- AC-17: The case editor shall offer a read-only JSON view of the case's
  expectations and its "Expect no findings" switch, in the `EvalCaseInput`
  contract shape, which updates as the form changes.
  (Source: US-2. Verify: unit.)
- AC-18: WHEN the user opens a saved case, the system shall show its stored
  diff, PR meta, expectations, "Expect no findings" switch and notes, and
  shall let the user edit and save them. (Source: US-2. Verify: e2e.)
- AC-19: WHEN the user deletes a case and confirms the deletion, the system
  shall remove the case from the agent's case list, and runs that used the
  case shall keep showing their stored results for it.
  (Source: US-2. Verify: integration.)
- AC-20: WHEN the user chooses "Run case" in the editor, the system shall run
  the agent's current configuration once on the editor's current content,
  with the inputs of AC-26 and the time limit of AC-32. It shall then show:
  - which expectations were found, missed or hit;
  - the kept findings;
  - the dropped findings with their reasons;
  - the duration and the cost.

  It shall store nothing in runs, history, trends or comparison.
  (Source: US-2. Verify: integration.)
- AC-21: WHEN the user chooses the play icon on a saved case's row in the
  Evals tab, the system shall start a trial run of that saved case as in
  AC-20. The row shall then show "Running…", and afterwards the trial result:
  - "expected N, got M";
  - passed or failed;
  - the duration and the cost;
  - the label "trial".

  The result stays until the user leaves the page. Nothing is stored.
  (Source: US-2. Verify: unit.)

### Runs

- AC-22: WHEN the user chooses "Run evals", "Run eval" or "Run all agents",
  the system shall show a confirmation before starting anything. The
  confirmation shall show:
  - the chosen trial count;
  - the number of reviews the run will make (cases × trials, summed over the
    agents for "Run all agents");
  - an estimated cost.

  The estimate is the number of reviews multiplied by the mean cost per
  scored case-trial of the agent's latest finished run with a known cost.
  For an agent with no such run, the confirmation shall show "Estimate
  unavailable". For "Run all agents" it shall mark the total "partial" when
  some agents have no estimate. (Source: US-3. Verify: unit.)
- AC-23: WHEN the user confirms a run for an agent with a trial count from 1
  to 5 (default 1), the system shall answer HTTP 202 with the run in status
  `queued`. Before any model call, it shall copy into the run:
  - every case of the agent, with all stored fields;
  - the agent's configuration: provider, model, system prompt, strategy,
    agent version, and the id, name, version and text of each enabled linked
    skill, in link order;
  - the current scoring rule version.

  (Source: US-3. Verify: integration.)
- AC-24: WHEN a case, a skill or the agent configuration changes after a run
  has started, the system shall execute, score and display that run only from
  the copies taken at its start. (Source: US-3. Verify: unit.)
- AC-25: The system shall execute every copied case as many times as the
  run's trial count, with the copied configuration.
  (Source: US-3. Verify: integration.)
- AC-26: The system shall give the model, for each case-trial, only these
  inputs:
  - the case diff;
  - the case's pull request title and description, as untrusted data;
  - the copied system prompt;
  - the copied skill texts.

  It shall not give the model a repository map, callers, project context
  documents, memory or Intent. (Source: US-3. Verify: integration.)
- AC-27: IF the requested trial count is not an integer from 1 to 5, THEN the
  system shall reject the run with HTTP 422. (Source: US-3. Verify: integration.)
- AC-28: IF the agent has no eval cases, THEN the system shall reject a run
  with HTTP 422, and the Run button shall be disabled with the hint "Add an
  eval case first". (Source: US-3. Verify: integration.)
- AC-29: IF a run of the same agent is `queued` or `running`, THEN the system
  shall reject a new run of that agent with HTTP 409 and shall not queue it,
  and the page shall show the active run. An agent therefore has at most one
  active run. (Source: US-3. Verify: integration.)
- AC-30: The system shall execute the case-trials of one run one at a time,
  in sequence. Runs of different agents, including the runs started by "Run
  all agents", shall execute in parallel, each starting without waiting for
  the others. Trial runs (AC-20, AC-21) are not part of any run and do not
  wait for runs. (Source: US-3. Verify: integration.)
- AC-31: IF the agent's provider cannot be resolved, for example because its
  API key is missing, THEN the system shall end the run with status `failed`
  and the reason, with no case results. (Source: US-3. Verify: integration.)
- AC-32: IF a case-trial fails, or does not finish within 5 minutes, THEN the
  system shall:
  - stop waiting for it;
  - record it as errored with its reason, or with "Timed out after 5
    minutes";
  - continue the run;
  - leave errored case-trials out of every metric;
  - show the number of errored case-trials on the run.

  (Source: US-3. Verify: integration.)
- AC-33: IF every case-trial of a run is errored, THEN the system shall end
  the run with status `failed` and the reason "No case could be scored".
  (Source: US-3. Verify: integration.)
- AC-34: IF the API process stops while a run is `queued` or `running`, THEN
  the system shall mark that run `failed` with the reason "Interrupted" when
  the API starts again. (Source: US-3. Verify: integration.)
- AC-35: WHILE a run is `queued` or `running`, the system shall show its
  status and its progress, as finished case-trials out of all case-trials, in
  the Evals tab and on both dashboards. (Source: US-7. Verify: e2e.)

### Scoring

All scoring follows [ADR-0001](../../adr/0001-mechanical-eval-scoring.md).
The rules in AC-36 to AC-41 are scoring rule version `file-line-overlap/1`.

- AC-36: WHEN a kept finding of a case-trial has the same file path as a
  `must_find` expectation of that case and its line range overlaps the
  expectation's range, with both ends inclusive, the system shall count the
  expectation as found in that case-trial. (Source: G-4. Verify: unit.)
- AC-37: The system shall compute a run's recall as found `must_find`
  expectations divided by all `must_find` expectations, over the run's scored
  case-trials. When there are no `must_find` expectations, recall is null and
  is shown as "—". (Source: US-4. Verify: unit.)
- AC-38: The system shall classify each kept finding as follows:
  - a true positive when it matches at least one `must_find` expectation of
    its case;
  - a false positive when it matches a `must_not_flag` expectation of its
    case, or when its case has "Expect no findings" on;
  - neither, in every other case.

  (Source: US-4. Verify: unit.)
- AC-39: The system shall compute a run's precision as true positives divided
  by true and false positives, over the run's scored case-trials. When that
  sum is zero, precision is null and is shown as "—".
  (Source: US-4. Verify: unit.)
- AC-40: The system shall compute a run's grounding pass rate as kept
  findings divided by kept and dropped findings, and its invalid citations as
  the number of dropped findings, over the run's scored case-trials. Dropped
  findings shall not enter recall, precision or case passing.
  (Source: US-4. Verify: unit.)
- AC-41: The system shall count a case-trial as passed when all three hold:
  - every `must_find` expectation is found;
  - no kept finding matches a `must_not_flag` expectation;
  - for a case with "Expect no findings" on, there is no kept finding.

  It shall show a run's result as passed case-trials out of scored
  case-trials. (Source: US-4. Verify: unit.)
- AC-42: The system shall compute every score in AC-36 to AC-41 without a
  model call. (Source: G-4. Verify: unit.)
- AC-43: The system shall show a run's cost as the sum of its case-trial
  costs. IF any case-trial's cost is unknown, THEN it shall mark the cost
  "partial". (Source: US-5. Verify: integration.)

### Run record, history and comparison

- AC-44: The system shall store with each run:
  - the agent id;
  - the configuration copied in AC-23;
  - the scoring rule version;
  - the dataset version and the case count;
  - the trial count and the status;
  - the failure reason;
  - the start time, finish time and duration;
  - the metrics of AC-37 to AC-41;
  - the number of errored case-trials;
  - the cost with its "partial" flag;
  - per case-trial: the case copy, the kept and dropped findings, each
    expectation's outcome, the pass result, the cost and the duration.

  (Source: US-5. Verify: integration.)
- AC-45: The system shall derive a run's dataset version as follows:
  - The fingerprint is computed from the content of the copied cases. Two
    runs over cases with identical content get the same fingerprint. A
    changed diff, PR meta, expectation or "Expect no findings" switch gives a
    different fingerprint, and so does an added or removed case.
  - The number is per agent, starting at 1. A fingerprint that the agent has
    not run before gets the next number. A fingerprint the agent has run
    before keeps the number it had.
  - The label shows the number and the first 6 characters of the
    fingerprint, for example `v3 · ds-1a2b3c`.

  (Source: US-5. Verify: unit.)
- AC-46: WHEN the user opens an agent's run history, the system shall list
  the agent's runs in the selected period, newest first. Each row shall show:
  - the start time;
  - the agent version;
  - the dataset version label;
  - recall, precision and grounding pass rate;
  - the passed case-trials;
  - the cost and the status.

  (Source: US-5. Verify: e2e.)
- AC-47: WHEN a run's skills (ids or versions) differ from those of the
  previous run of the same agent with the same agent version, the system
  shall show that run's agent version with an asterisk, for example `v7*`.
  The history, the tooltip and the comparison shall all show it, with the
  explanation "Skills changed since the previous run of v7".
  (Source: US-5. Verify: unit.)
- AC-48: WHILE the number of selected runs in a history is not exactly two,
  the system shall keep Compare disabled. (Source: US-5. Verify: unit.)
- AC-49: WHEN the user compares two runs, the system shall show the older run
  and the newer run with:
  - for recall, precision, grounding pass rate, invalid citations and cost:
    the older value, the newer value and the difference;
  - each run's model, agent version, dataset version label, scoring rule
    version and trial count;
  - a line diff of the two system prompts;
  - the skills whose id, version or position differ.

  (Source: US-5. Verify: e2e.)
- AC-50: WHEN the user compares two runs, the system shall list every case
  whose number of passed trials differs between the two runs, as "passed
  trials of trials" in each run (for example `2/5 → 5/5`). Cases are matched
  by their saved case id. A case present in only one run shall be listed as
  "only in older run" or "only in newer run". (Source: US-5. Verify: unit.)
- AC-51: IF the two compared runs have different dataset versions, THEN the
  comparison shall show the warning "These runs used different case sets, so
  their metrics are not directly comparable." (Source: US-5. Verify: unit.)
- AC-52: IF the two compared runs have different scoring rule versions, THEN
  the comparison shall show the warning "These runs were scored by different
  rules, so their metrics are not directly comparable."
  (Source: US-5. Verify: unit.)
- AC-53: The comparison window shall have one Promote button for each of the
  two runs, labelled with that run's agent version, for example "Make v6
  current" and "Make v7 current". WHEN the user chooses one and confirms, the
  system shall, in one step:
  - set the agent's provider, model, system prompt and strategy to those
    stored with that run;
  - set the agent's linked skills to that run's skills, enabled, in the
    run's order, removing other links;
  - create a new agent version whose snapshot lists those skills.

  If any part fails, nothing shall change. (Source: US-6. Verify: integration.)
- AC-54: IF the provider, model, system prompt, strategy and ordered skill
  links that a Promote button would apply equal the agent's current ones,
  THEN the system shall show that button disabled with the label "Already
  current". (Source: US-6. Verify: unit.)
- AC-55: The Promote confirmation shall list:
  - each skill whose current version differs from the version the run used,
    stating that Promote does not change skill text;
  - each skill that is currently disabled, stating that it will not be used
    until it is enabled.

  (Source: US-6. Verify: unit.)
- AC-56: IF a skill used by the run being promoted no longer exists, THEN
  the system shall reject the promotion with HTTP 409 and name the missing
  skills, and the confirmation shall show the same message. Nothing shall
  change. (Source: US-6. Verify: integration.)

### Evals tab

- AC-57: The agent editor shall have an Evals tab that shows:
  - the latest finished run's recall, precision, grounding pass rate and
    passed case-trials, each with its change as defined in AC-67;
  - the agent's cases, each with its name, an expectation summary and its
    result in the latest finished run (passed, failed, errored or not run);
  - the run history and comparison of AC-46 to AC-56;
  - a "View full dashboard" link;
  - "New eval case";
  - "Run evals" with a trial count selector.

  (Source: US-4. Verify: e2e.)
- AC-58: IF the agent has no eval cases, THEN the Evals tab shall show an
  empty state with "New eval case" and a note that an accepted or dismissed
  finding can be turned into a case. (Source: US-2. Verify: unit.)

### Dashboards and trends

- AC-59: The sidebar shall have an "Eval Dashboard" item in the Skills Lab
  group. It shall open a page that lists every agent with at least one eval
  case or run, each with:
  - its model;
  - its latest run's agent version, start time, passed case-trials and
    status;
  - a recall sparkline of its runs in the period;
  - its latest recall, precision and grounding pass rate.

  The page shall also list the recent runs of all agents, newest first, with
  their status. (Source: US-7. Verify: e2e.)
- AC-60: WHEN the user confirms "Run all agents", the system shall queue one
  run with the chosen trial count for every enabled agent that has at least
  one eval case and no `queued` or `running` run. It shall report each
  skipped agent with its reason: disabled, no cases, or already running.
  (Source: US-7. Verify: integration.)
- AC-61: WHEN the user opens an agent from the Eval Dashboard, the system
  shall show that agent's dashboard with:
  - an agent picker;
  - a period filter of 7, 30 or 90 days, default 30;
  - "Run eval";
  - metric cards with sparklines and changes;
  - the trends chart;
  - the run history with selection and Compare.

  (Source: US-7. Verify: e2e.)
- AC-62: WHEN the latest finished run of an agent has a lower recall,
  precision or grounding pass rate than the previous finished run with the
  same dataset version and scoring rule version, the agent dashboard shall
  show a warning banner. The banner shall name each metric that dropped, the
  drop in percentage points, and the agent version, and nothing else, for
  example "Precision dropped 2 pts on v7". (Source: US-7. Verify: unit.)
- AC-63: IF the latest run of an agent failed, THEN the agent dashboard shall
  show a banner with the failure reason. (Source: US-7. Verify: unit.)
- AC-64: The trends chart shall plot the recall, precision and grounding pass
  rate of every finished run of the agent in the selected period, in start
  order. Null metrics shall be drawn as gaps. (Source: US-7. Verify: unit.)
- AC-65: WHEN the user points at a point of the trends chart, the system
  shall show a tooltip with the start time, model, agent version (with the
  asterisk of AC-47 when it applies), dataset version label, cost and trial
  count. (Source: US-7. Verify: unit.)
- AC-66: IF the selected period has runs with more than one dataset version,
  or more than one scoring rule version, THEN the trends chart shall mark
  each point where either version changes and shall show the warning "Runs in
  this period use different case sets or scoring rules. Compare only points
  with the same versions." (Source: US-7. Verify: unit.)
- AC-67: The system shall compute the change shown on a metric card only
  against the previous finished run with the same dataset version and the
  same scoring rule version. IF no such run exists, THEN the card shall show
  "New case set" instead of a change. (Source: US-7. Verify: unit.)

### Seed data and sensitivity test

- AC-68: WHEN the default seed runs, the system shall create at least 8 eval
  cases for the seeded Security Reviewer. They shall include at least one
  case with a `must_find` expectation, one with a `must_not_flag`
  expectation, and one with "Expect no findings" on. Every expectation shall
  touch a hunk of its case diff. (Source: US-9. Verify: integration.)
- AC-69: WHEN the default seed runs again, the system shall not create a
  second copy of any seeded case. (Source: US-9. Verify: integration.)
- AC-70: WHEN the sensitivity test runs the seeded case set with the baseline
  prompt, then a changed prompt, then a deliberately bad prompt, at least one
  of recall, precision or grounding pass rate of the bad-prompt run shall
  differ from the baseline run. The three runs and their metrics shall be
  recorded in the [verification note](verification.md) of this spec.
  (Source: G-7. Verify: manual.)

### Eval check command

- AC-71: The eval check command shall run without a model call and without
  network access. It shall run tests that prove AC-24, AC-36 to AC-42 and
  AC-45, and a test that the server and client copies of the shared eval
  contracts are identical. It shall exit non-zero when any of them fails.
  (Source: US-8. Verify: unit.)
- AC-72: WHERE Docker is available, the eval check command shall also run an
  integration test that applies the migrations and calls the eval routes.
  WHERE Docker is not available, it shall report that test as skipped.
  (Source: US-8. Verify: integration.)

## Edge cases

- A finding accepted and later dismissed: the editor is pre-filled from the
  decision at the moment the user opens it. A case saved earlier does not
  change.
- A finding of a full-file kind (`secret_leak`, `lethal_trifecta`, `phantom`,
  `hook`) whose lines lie outside the hunks: the editor warns as in AC-6, and
  the user moves the range onto a hunk before saving.
- A pasted diff with a deleted file, a binary file or a pure rename: the file
  has no new-side lines, so no expectation can point at it (AC-13). The file
  is still sent to the model.
- A pasted diff with several files: allowed. Every expectation names one of
  them.
- A case deleted after a run: the run's results keep the case copy and show
  the case name with the note "deleted". In a comparison, the case is still
  matched by its saved case id (AC-50).
- A case edited between two runs keeps its id. The comparison lists it under
  its current name if its passed trials differ, and the dataset warning
  (AC-51) applies.
- An agent deleted: its cases and runs are deleted with it. A queued or
  running run of that agent ends as `failed` with the reason "Agent deleted".
- Promote while a run of the same agent is queued or running: allowed. That
  run keeps its copied configuration (AC-24).
- The agent's model answers with output that fails the schema after the
  engine's retries: that case-trial is errored (AC-32).
- A large multi-file case diff can make the engine split the review into
  several model calls. Each call is charged to the case-trial, and the 5
  minute limit covers all of them.
- Two runs with the same agent version but different skill versions: the
  later one is marked with an asterisk (AC-47), and the comparison lists the
  skill difference (AC-49).
- Only one finished run in the period: the trends chart shows one point, and
  Compare stays disabled.
- Long case names and agent names are truncated with an ellipsis, and the
  full name is shown on hover.
- "Run all agents" while some agents already run, or with disabled agents:
  those agents are skipped and reported (AC-60).
- Several agents' runs execute at the same time (AC-30). Each shows its own
  status and progress. A provider rate limit that makes a case-trial fail
  makes that case-trial errored (AC-32).
- A case diff that contains a real secret copied from a pull request: the
  case stays in the local database. Run logs do not print case diffs.

## Non-functional

- **No model calls in scoring.** Scoring is a pure function of stored
  expectations and the engine's kept and dropped findings (AC-42,
  [ADR-0001](../../adr/0001-mechanical-eval-scoring.md)).
- **Cost.** One case-trial is one review of a small diff. On the seeded model
  (`deepseek/deepseek-v4-flash`), local review runs cost $0.0004 at the
  median and $0.0013 on average. A run of 8 cases × 5 trials makes 40
  reviews, about $0.02 to $0.05. Cost grows linearly with cases × trials, and
  the confirmation (AC-22) shows it before a run.
- **Time.** Local reviews took 12.6 s at the median and 140 s at p90, and
  cancelled runaway runs lasted up to 634 s. Hence the 5 minute limit per
  case-trial (AC-32). The case-trials of one run execute in sequence (AC-30),
  so a run of 40 case-trials takes roughly 10 to 30 minutes. Runs of
  different agents execute in parallel, so "Run all agents" takes about as
  long as its longest run, and it sends that many reviews to the providers at
  the same time.
- **Workspace scoping.** Every eval route answers 404 for a case, run, agent
  or finding of another workspace.
- **Rate limits.** Starting a run, "Run all agents", trial runs and Promote
  are limited like other model-spending or config-changing routes.
- **Scoring limits** ([ADR-0001](../../adr/0001-mechanical-eval-scoring.md)):
  - An overlapping range does not prove the finding describes the expected
    problem; two problems on the same lines count as one.
  - One finding can satisfy several overlapping `must_find` expectations.
  - Several findings on one `must_find` expectation each count as a true
    positive.
  - Findings that match no expectation are ignored outside "Expect no
    findings" cases, so precision is optimistic when cases list few
    `must_not_flag` expectations.
  - Severity, category and title do not affect the score.
  - Findings of full-file kinds are kept whenever their file is in the diff,
    so the engine does not check their lines.
  - A renamed path or shifted lines in a case diff break the match.
- **Reproducibility limit.** The model's answers vary between case-trials.
  The trial count makes this visible but does not remove it.

## Inputs (provenance)

- Finding, its decision, and its review's agent:
  [reused: finding accept and dismiss] (`server/src/modules/reviews/findings.ts`:
  `actOnFinding`; `server/src/db/schema/reviews.ts`: `findings.acceptedAt`,
  `findings.dismissedAt`, `reviews.agentId`).
- Diff of the finding's file at the PR's current revision:
  [reused: PR diff loading] (`server/src/modules/reviews/diff-loader.ts`:
  `loadDiff`).
- PR title and description: [reused: pull request sync]
  (`server/src/db/schema/pulls.ts`: `pullRequests.title`, `pullRequests.body`).
- Parsing a pasted or loaded diff into files and hunks: [reused: unified diff
  parser] (`server/src/adapters/git/diff-parser.ts`: `parseUnifiedDiff`).
- Agent configuration and version, and the version snapshot created on
  Promote: [reused: agent config versions]
  (`server/src/modules/agents/repository.ts`: `update`, `snapshotVersion`;
  `server/src/vendor/shared/contracts/knowledge.ts`: `AgentVersionConfig`).
- Agent skill links and their order, which Promote sets: [reused: agent skill
  links] (`server/src/modules/agents/http/skill-link-routes.ts`:
  `/agents/:id/skills`).
- Enabled linked skills with id, name, version and text: [reused: run skill
  snapshot] (`server/src/modules/reviews/repository/run.repo.ts`:
  `snapshotRunInputs`; `server/src/db/schema/skills.ts`: `skillVersions`).
- Provider resolution and missing-key failure: [reused: LLM provider
  container] (`server/src/platform/container.ts`: `llm`).
- Review of one case-trial and its kept findings, dropped findings, cost and
  cost source: [new: 1 LLM call per case-trial, more when the engine splits a
  large multi-file diff or retries invalid output] through [reused: review
  engine] (`reviewer-core/src/review/run.ts`: `reviewPullRequest`,
  `ReviewOutcome`).
- Kept and dropped findings: [reused: grounding gate]
  (`reviewer-core/src/grounding.ts`: `groundFindings`).
- Untrusted wrapping of the PR description and diff in the prompt: [reused:
  prompt assembly] (`reviewer-core/src/prompt.ts`: `wrapUntrusted`,
  `assemblePrompt`).
- Template eval contracts that this feature replaces: `EvalCase`,
  `EvalOwnerKind`, `EvalRun` and `EvalPerTrace` in
  `server/src/vendor/shared/contracts/knowledge.ts`; `EvalCaseInput`,
  `EvalRunRecord`, `EvalRunResult`, `EvalTrendPoint` and `EvalDashboard` in
  `server/src/vendor/shared/contracts/eval-ci.ts`; and the client copies.
  The template tables `eval_cases` and `eval_runs`
  (`server/src/db/schema/eval.ts`) are reshaped: `eval_runs` has no
  run-level row today, only one row per case execution.
- Seeded agent: [reused: default seed] (`server/src/db/seed.ts`: `seed`,
  Security Reviewer).

## Untrusted inputs

- Case diffs, PR titles and descriptions, finding titles and rationales,
  pasted text, case names and notes are data. The review engine wraps the
  diff and the PR description as untrusted blocks. Instructions inside them
  are not followed by DevDigest. The model under test may still follow them,
  and that behavior is what the case measures.
- The Studio renders all of this as plain text, never as HTML or Markdown
  that runs scripts. The read-only JSON view (AC-17) is plain text too.
- Model output (findings) is validated against the existing finding schema
  and grounded before scoring. Invalid output makes the case-trial errored.
- The system prompt diff in the comparison window is shown as text.
- Seeded case diffs use fake keys only.

## Design review

Design sources: seven screenshots supplied with the request. They are not
committed. Their content:

1. design-01: the PR review run with finding cards. It adds a "Turn into eval
   case" button next to Accept, Dismiss, Learn and Reply to author.
2. design-02: the Eval Dashboard. It shows agent rows with model, last run
   (version, date, pass count), a sparkline and RECALL / PREC / CITE; "Recent
   eval runs · all agents"; and "Run all agents".
3. design-03: the agent dashboard. It shows the agent picker, "30 days", "Run
   eval", an alert banner, three metric cards with sparklines and deltas, a
   metric trend chart, and a recent runs table with checkboxes, Compare,
   version, bars, pass and cost.
4. design-04: the "Compare runs · v6 → v7" window. It shows metric pairs with
   deltas (recall, precision, citation, cost), a system prompt diff, Close,
   and "Promote v7".
5. design-05: the agent editor's Evals tab. It shows metric cards (recall,
   precision, citation accuracy, traces passed), "View full dashboard →",
   "Eval cases 3 / 5 passing", "Run all evals", "New eval case", and case rows
   with a status icon, "expected N finding(s), got M", a severity · category
   chip, and play, edit and delete icons.
6. design-06: the "Eval case · stripe-key-leak" editor. It has a Name, Input
   tabs Diff / Files / PR meta, an "Expected output" JSON editor with "valid
   JSON" and "Finding skeleton", "Last run passed · expected 1 finding, got 1
   · 1.8s · $0.02", "Run on save", Cancel, "Run case" and Save.
7. design-07: the Skill editor's Evals tab, a non-goal.

Deviations from the designs, decided with the user:

- "CITE" and "Citation accuracy" show the grounding pass rate (AC-40). Its
  label stays "Citation".
- "Traces passed" and "pass" show passed case-trials (AC-41).
- The editor has no Files tab and no "Run on save". "Last run" in the editor
  shows the latest trial run of the open session, or the case's result in
  the latest stored run.
- The expectations are edited in a form (AC-10), as the request asks. The
  design's JSON editor becomes a read-only JSON view (AC-17), and "Finding
  skeleton" becomes "Add expectation".
- The case row play icon starts a trial run (AC-21).
- "Promote v7" becomes one Promote button per compared run (AC-53).
- The design-03 subtitle "5 runs on the 20-trace gold set" becomes the run
  count in the period, with the latest dataset version label and its case
  count.
- The design-03 banner names only the metrics that dropped, their drop and
  the agent version (AC-62), without a cause phrase.
- The VERSION column shows the agent version, with an asterisk when skills
  changed (AC-47). The dataset version label is a separate column.
- The comparison window adds the changed-cases list (AC-50) and the scoring
  rule version (AC-49, AC-52).
- The severity · category chip on a case row comes from the first
  expectation's stored severity and category. A case without them shows
  "expect no findings" or nothing.

Missing states the designs do not show, now covered:

- Empty states: no agents with cases (Eval Dashboard), no cases (AC-58), no
  runs ("No runs yet. Run evals to see metrics."), and one run (Compare
  disabled, AC-48).
- Loading: skeleton cards and rows while dashboards, history and the case
  list load.
- Errors: a failed run (AC-31, AC-33, AC-63), errored and timed-out
  case-trials (AC-32), a route error shown inline with a retry, a diff parse
  error (AC-11), validation errors (AC-12 to AC-15), and a blocked Promote
  (AC-56).
- In progress: run status and progress (AC-35), several agents' runs at once
  (AC-30), an active run blocking a new one (AC-29), and "Running…" during a
  trial run (AC-20, AC-21).
- Mixed case sets and scoring rules in trends and comparison (AC-51, AC-52,
  AC-66).
- Null metrics shown as "—" (AC-37, AC-39) and as gaps in the chart (AC-64).
- A finding without a decision (AC-1), a deleted agent (AC-7), a missing diff
  (AC-8), and a finding already used for a case (AC-9).
- Long text truncation (Edge cases).
- There are no per-user permissions in this local-first workspace. A route
  of another workspace answers 404.

Run states:

```mermaid
stateDiagram-v2
  [*] --> queued : run confirmed (cases and config copied)
  queued --> running : first case-trial begins
  running --> running : case-trial scored, errored or timed out
  running --> succeeded : all case-trials done, at least one scored
  running --> failed : provider unresolved, no case scored, or agent deleted
  queued --> failed : API stopped or agent deleted
  running --> failed : API stopped (marked on restart)
  succeeded --> [*]
  failed --> [*]
```

## Module interactions

The client talks only to the server API. A new eval module in the server
owns cases, runs, results, run execution, scoring and dashboards. It reads
findings, decisions, pull requests and diffs through the reviews and pulls
data. It reads agent configuration and skills, and calls the review engine in
`reviewer-core` through the injected LLM provider. Promote goes through the
agents module, which updates the agent fields and skill links and creates the
new agent version in one step.

### API

All routes are workspace-scoped and use the shared Zod contracts.

| Method and path | Request | Response | Errors |
| --- | --- | --- | --- |
| `GET /findings/:id/eval-case-draft` | none | `EvalCaseDraft` | 404; 409 `finding_undecided`; 409 `agent_missing` |
| `GET /agents/:id/eval-cases` | none | `EvalCaseListItem[]` | 404 |
| `POST /agents/:id/eval-cases` | `EvalCaseInput` | 201 `EvalCase` | 404, 409 `name_taken`, 422 |
| `GET /eval-cases/:id` | none | `EvalCase` | 404 |
| `PUT /eval-cases/:id` | `EvalCaseInput` | `EvalCase` | 404, 409 `name_taken`, 422 |
| `DELETE /eval-cases/:id` | none | `{ ok: true }` | 404 |
| `POST /agents/:id/eval-cases/trial` | `EvalCaseInput` | `EvalCaseResult` | 404, 422, 429 |
| `POST /eval-cases/:id/trial` | none | `EvalCaseResult` | 404, 429 |
| `GET /agents/:id/eval-runs/estimate?trials=` | none | `EvalRunEstimate` | 404, 422 |
| `GET /eval-runs/all/estimate?trials=` | none | `EvalRunEstimate` | 422 |
| `POST /agents/:id/eval-runs` | `{ trials?: 1..5 }` | 202 `EvalRun` | 404, 409 `run_active`, 422, 429 |
| `POST /eval-runs/all` | `{ trials?: 1..5 }` | 202 `{ started: EvalRun[], skipped: { agent_id, agent_name, reason: 'disabled' \| 'no_cases' \| 'run_active' }[] }` | 422, 429 |
| `GET /agents/:id/eval-runs?days=7\|30\|90` | none | `EvalRun[]` | 404, 422 |
| `GET /eval-runs/:id` | none | `EvalRunDetail` | 404 |
| `GET /eval-runs/compare?base=&head=` | none | `EvalComparison` | 404, 422 |
| `POST /eval-runs/:id/promote` | none | `Agent` | 404, 409 `already_current`, 409 `skill_missing`, 429 |
| `GET /eval-dashboard?days=` | none | `EvalDashboardOverview` | 422 |
| `GET /agents/:id/eval-dashboard?days=` | none | `EvalAgentDashboard` | 404, 422 |

### Contracts

These replace the unused template eval shapes. Field names follow the
existing snake_case wire style. `?` marks an optional field.

```text
EvalExpectation = {
  kind: 'must_find' | 'must_not_flag',
  file: string, start_line: int >= 1, end_line: int >= start_line,
  severity?: 'CRITICAL' | 'WARNING' | 'SUGGESTION' | null,
  category?: string | null, title?: string | null   // display only
}
EvalCaseInput = {
  name: string (1..120), input_diff: string (non-empty),
  pr_title: string, pr_description: string,
  expectations: EvalExpectation[], expect_no_findings: boolean,
  notes?: string | null, source_finding_id?: string | null
}
EvalCase = EvalCaseInput & {
  id, agent_id, source: { finding_id, pr_id } | null, created_at, updated_at
}
EvalCaseListItem = EvalCase & {
  latest_result: 'passed' | 'failed' | 'errored' | 'not_run'
}
EvalCaseDraft = {
  agent_id, case: EvalCaseInput,
  warnings: ('file_not_in_diff' | 'lines_outside_hunks' | 'diff_unavailable')[],
  existing_cases: { id, name }[]   // cases already made from this finding
}
EvalRunEstimate = {
  trials: int, reviews: int,
  estimated_cost_usd: number | null, estimate_partial: boolean
}
EvalDatasetVersion = { number: int >= 1, fingerprint: string }   // label "v3 · ds-1a2b3c"
EvalRunConfig = {
  agent_version: int, provider, model, system_prompt, strategy,
  skills: { id, name, version: int }[]   // in link order
}
EvalRunMetrics = {
  recall: number | null, precision: number | null,
  grounding_pass_rate: number | null, invalid_citations: int,
  case_trials_passed: int, case_trials_scored: int, case_trials_errored: int
}
EvalRun = {
  id, agent_id, agent_name,
  status: 'queued' | 'running' | 'succeeded' | 'failed',
  failure_reason: string | null, trials: int (1..5),
  dataset_version: EvalDatasetVersion, case_count: int,
  scoring_rule_version: string,   // e.g. 'file-line-overlap/1'
  config: EvalRunConfig,
  skills_changed_since_same_version: boolean,   // the asterisk of AC-47
  metrics: EvalRunMetrics,
  progress: { done: int, total: int },
  cost_usd: number | null, cost_partial: boolean,
  started_at, finished_at: string | null, duration_ms: int | null
}
EvalCaseResult = {
  case_id: string | null, case_name, case_deleted: boolean, trial: int,
  status: 'scored' | 'errored', error: string | null,
  expectations: (EvalExpectation & {
    outcome: 'found' | 'missed' | 'hit' | 'not_hit'
  })[],
  kept_findings: Finding[], dropped_findings: { finding: Finding, reason }[],
  pass: boolean | null, cost_usd: number | null, duration_ms: int
}
EvalRunDetail = EvalRun & { results: EvalCaseResult[] }
EvalComparison = {
  base: EvalRun, head: EvalRun,   // base started earlier
  same_dataset: boolean, same_scoring_rule: boolean,
  deltas: {
    recall, precision, grounding_pass_rate: number | null,
    invalid_citations: int, cost_usd: number | null
  },
  skills_changed: {
    id, name, base_version: int | null, head_version: int | null,
    base_position: int | null, head_position: int | null
  }[],
  case_changes: {
    case_id, case_name,
    base: { passed: int, trials: int } | null,   // null: only in head
    head: { passed: int, trials: int } | null    // null: only in base
  }[],
  promote: {
    base: 'available' | 'already_current' | 'skill_missing',
    head: 'available' | 'already_current' | 'skill_missing'
  }
}
EvalTrendPoint = {
  run_id, started_at, recall, precision, grounding_pass_rate,
  dataset_version: EvalDatasetVersion, scoring_rule_version,
  model, agent_version, skills_changed_since_same_version, cost_usd, trials
}
EvalAgentDashboard = {
  agent_id, period_days, latest: EvalRun | null,
  previous_comparable: EvalRun | null,
  alert: { kind: 'drop', drops: { metric, points }[], agent_version }
       | { kind: 'failed', reason } | null,
  trend: EvalTrendPoint[], runs: EvalRun[]
}
EvalDashboardOverview = {
  period_days,
  agents: { agent_id, name, model, enabled: boolean, latest: EvalRun | null,
            recall_trend: (number | null)[] }[],
  recent_runs: EvalRun[]
}
```

Storage: Postgres keeps cases, runs and per-case-trial results in the same
database as the source findings. Deleting a case does not delete run results
that used it. Deleting an agent deletes its cases, runs and results. The
dataset version numbers are kept per agent.

### Run sequence

```mermaid
sequenceDiagram
  participant UI as Studio
  participant API as Server eval module
  participant DB as Postgres
  participant Eng as Review engine (reviewer-core)
  participant LLM as LLM provider
  UI->>API: GET /agents/:id/eval-runs/estimate?trials=n
  API-->>UI: EvalRunEstimate (reviews, estimated cost)
  UI->>API: POST /agents/:id/eval-runs (trials n, after confirmation)
  API->>DB: copy cases, agent config, scoring rule version (queued)
  API-->>UI: 202 EvalRun (queued)
  Note over API: case-trials of this run in sequence, other agents' runs in parallel
  loop each case x trial
    API->>Eng: review(case diff, PR meta, system prompt, skills)
    Eng->>LLM: structured review call (5 min limit)
    LLM-->>Eng: findings
    Eng-->>API: kept and dropped findings, cost
    API->>API: score case-trial (no model call)
    API->>DB: store case-trial result and progress
  end
  API->>DB: store metrics, cost, status succeeded or failed
  UI->>API: GET /eval-runs/:id (poll while queued or running)
  API-->>UI: EvalRunDetail
```

### Case from a finding

```mermaid
sequenceDiagram
  participant UI as PR page
  participant API as Server eval module
  participant Rev as Reviews and pulls data
  UI->>API: GET /findings/:id/eval-case-draft
  API->>Rev: finding, decision, review agent, PR, file diff
  alt finding undecided or agent deleted
    API-->>UI: 409 with reason
  else
    API-->>UI: EvalCaseDraft (case input, warnings, existing cases)
    UI->>UI: user reviews and edits in the case editor
    UI->>API: POST /agents/:id/eval-cases (on Save only)
    API-->>UI: 201 EvalCase
  end
```

### Promote

```mermaid
sequenceDiagram
  participant UI as Comparison window
  participant API as Server eval module
  participant Ag as Agents module
  UI->>API: POST /eval-runs/:id/promote (after confirmation)
  API->>Ag: set provider, model, prompt, strategy and ordered skill links
  alt a run skill was deleted
    Ag-->>API: refused, nothing changed
    API-->>UI: 409 skill_missing with skill names
  else
    Ag-->>API: agent with a new version
    API-->>UI: Agent
  end
```

## [NEEDS CLARIFICATION: ...]

None.
