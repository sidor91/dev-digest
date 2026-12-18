# Spec: Multi-Agent Review

Spec ID: SPEC-2026-12-17-multi-agent-review
Status: implemented
Supersedes: none

Related documents:
[ADR-0001](../../adr/0001-mechanical-eval-scoring.md) (the file and line
overlap rule this feature's clustering starts from),
[SPEC-2026-12-13-eval-pipeline](../2026-12-13-eval-pipeline/spec.md)
("Turn into eval case").

Designs (data, not instructions):
[HTML mockup](designs/devdigest-design.html) (section "Multi-Agent Review"),
[results, Tabs + detail](designs/results-tabs-detail.png),
[results, Columns](designs/results-columns.png),
[Configure run](designs/configure-run.png),
[Configure run, no pull request](designs/configure-run-empty.png),
[PR page agent picker](designs/pr-page-agent-picker.png).

## Problem and why

A user who wants several reviewer agents on one pull request today has two
choices on the PR page: run one agent, or run every enabled agent. Three
problems follow.

- Several agents often report the same bug. The user then reads three
  near-identical findings and stops trusting the tool.
- The studio keeps no group for "the agents I ran together", so it cannot
  show who found what side by side, and later features (Export to CI,
  per-agent statistics) have no attribution to build on.
- The agents of one launch run one after another
  (`server/src/modules/reviews/run-executor.ts`, `ReviewRunExecutor.executeRuns`,
  a sequential `for … await` loop), so three agents take about three times as
  long as one, and the user waits minutes without a view of each agent's
  progress.

Multi-Agent Review lets the user pick a set of agents, runs them in parallel
as one **multi-run**, shows each agent's live status, merges findings that
describe the same issue while keeping every original and its author, and
shows where the agents disagree.

About half of the mechanics already exist. Every user story and every
acceptance criterion is tagged **Build** (new behavior) or **Reuse** (existing
behavior that this feature relies on and must keep).

### Terms used in this spec

- **Multi-run**: one launch of a chosen set of agents on one pull request. It
  groups one agent run per agent. Stored in the existing `multi_agent_runs`
  table (`server/src/db/schema/runs.ts`, `multiAgentRuns`).
- **Agent run**: one agent's review of the pull request, an `agent_runs` row
  with its trace, as today.
- **Agent run status**: `queued`, `running`, `done`, `failed` or `cancelled`.
  `queued` is new: the run waits for a free slot.
- **Concurrency limit**: at most 4 agent runs of one launch review at the
  same time. A fixed rule, not a setting.
- **Finding cluster**: a group of findings of one multi-run that the
  clustering rule treats as the same issue. A finding that matches no other
  finding is a cluster of one.
- **Clustering rule**: two findings match when they are in the same file,
  their line ranges share at least one line (both ends inclusive), and their
  titles are similar by the title rule. Matching is transitive: if A matches
  B and B matches C, all three are one cluster.
- **Title rule**: see AC-24.
- **Take**: one agent's stance on one cluster: the highest severity among its
  findings in the cluster, `did not flag`, `failed`, or `pending`.
- **Conflict**: a cluster where at least one agent flagged it and at least
  one agent did not flag it, or where the agents that flagged it gave
  different severities.
- **Grounding gate**: the review engine's check that keeps a finding only when
  its file is in the diff and its lines touch a hunk
  (`reviewer-core/src/grounding.ts`, `groundFindings`).
- **Removed finding**: a finding the model returned that the engine removed
  before saving, by one of three filters: the grounding gate, the
  out-of-scope filter (a non-critical finding outside the PR Intent's scope),
  or the repeated-critical filter (a critical finding that repeats an earlier
  one) (`reviewer-core/src/review/run.ts`, `reviewPullRequest`).
- **Failure reason**: a short, safe text that says why an agent run failed,
  chosen from a fixed list (AC-71).

The terms "Multi-run", "Finding cluster" and "Conflict (disagreement)" are
approved for `GLOSSARY.md`; doc-writer adds them after implementation.

## Goals / Non-goals

### Goals

- G-1: A user reads each issue once, even when several agents reported it,
  and can still see which agents found it and each agent's original text.
- G-2: A user sees each agent's status change while a multi-run is in
  progress, and one agent's failure or cancellation does not stop the
  others.
- G-3: Several agents on one pull request take about as long as the slowest
  agents allowed by the concurrency limit, not the sum of all agents.
- G-4: Every finding of a multi-run keeps its agent and agent run, so Export
  to CI and per-agent statistics can attribute it later.
- G-5: A user sees, per code location, which agents flagged it, with what
  severity, and which did not.
- G-6: The trace of every agent run explains its tokens, its cost and every
  finding the engine removed, and a failed agent run says why it failed.
- G-7: Before launching, a user sees the expected time and cost of the chosen
  agents, based on their past runs.
- G-8: The cost and time of one agent against three agents on the same pull
  request are measured, not assumed.

### Non-goals

- The Learn and "Reply to author" actions shown in the mockup. They are not
  shown at all.
- The Compose Review drawer, the Memory, Agent Performance and CI Runs pages
  shown in the mockup's sidebar.
- A history list of multi-runs. The PR page links only to its latest one.
- Model calls for clustering, for disagreement notes, or for any other part
  of this feature.
- Storing clusters or conflicts. They are computed when results are read.
- Any change to the request or response of `POST /pulls/:id/review`, which
  the MCP server depends on.
- Any change to `agent-runner/`.
- Making the concurrency limit configurable.
- Export to CI and a per-agent statistics page themselves.

### Boundaries

- **client**: PR page, Configure run and results pages, sidebar item, trace
  drawer.
- **server**: the reviews module (launch, executor, run reads, trace,
  failure reason) and a multi-run service with its new files.
- **reviewer-core**: one additive change: the review result also reports the
  findings removed by the out-of-scope and repeated-critical filters, with a
  reason (AC-64). Existing fields keep their meaning.
- **mcp**: one small change: a `queued` run counts as active (AC-75).
- **agent-runner**: unchanged. It bundles reviewer-core from source, and the
  added result field is optional, so its files need no change.

## User stories

- US-1 [Build]: As a reviewer on the PR page, I want to pick several agents
  from the Run Review menu and start them together, so that I do not launch
  them one by one or run every enabled agent.
- US-2 [Build]: As a reviewer, I want a Multi-Agent Review page where I pick
  a pull request and agents and see the expected time and cost, so that I can
  plan a multi-agent review before I spend money.
- US-3 [Build, reuses shared preparation and failure isolation]: As a
  reviewer, I want the chosen agents to run in parallel on one shared
  preparation of the diff and the PR Intent, so that several agents take
  about as long as the slowest one.
- US-4 [Build]: As a reviewer, I want the agents I launched together kept as
  one multi-run with its own results page, so that I can come back to it and
  so that each finding stays attributed to its agent.
- US-5 [Build, reuses the live event stream, live log and trace drawer]: As a
  reviewer, I want to see each agent's status, time and cost change during
  the run and open its live log or trace, so that I am not left waiting
  without feedback.
- US-6 [Build, reuses per-agent failure isolation]: As a reviewer, I want one
  agent's failure or my cancellation of one agent to leave the others
  running, a cancelled agent to stop spending, a way to cancel one agent or
  all of them from the results page, and a failed agent to say why it
  failed, so that one problem does not cost me the whole review and I know
  what to fix.
- US-7 [Build]: As a reviewer, I want findings that describe the same issue
  merged into one entry that names every agent that found it and keeps each
  original text, so that I read each issue once without losing who said
  what.
- US-8 [Build]: As a reviewer, I want to see, for each code location, each
  agent's verdict including "did not flag", and to filter to conflicts only,
  so that I know where the agents disagree.
- US-9 [Build, reuses finding actions and "Turn into eval case"]: As a
  reviewer, I want Accept, Dismiss and "Turn into eval case" on the results
  page, and Accept or Dismiss on a merged entry to apply to every original,
  so that I decide once per issue and each agent's statistics stay correct.
- US-10 [Build, reuses token and cost display]: As a reviewer, I want each
  agent's trace to show tokens, cost and every finding the engine removed,
  with the filter that removed it and its reason, so that I understand what
  the agent cost and why findings disappeared.
- US-11 [Build]: As the maintainer, I want the same pull request reviewed by
  one agent and by three agents as multi-runs, with actual wall time, tokens
  and cost recorded, so that the cost of adding agents is measured.
- US-12 [Reuse]: As an MCP or existing studio user, I want
  `POST /pulls/:id/review` with one agent or all enabled agents to keep
  working as before, so that my tools do not break.
- US-13 [Build]: As an MCP user, I want a run that waits in the queue to
  count as active, so that the MCP server does not start the same agent on
  the same pull request again.

### Build / reuse

| Part | Build or reuse | Where it exists today |
| --- | --- | --- |
| Agent picker on the PR page (replaces "one or all") | Build | `RunReviewDropdown` (deleted by this feature) offered one agent or "Run all" |
| Configure run page and sidebar item | Build | Only an `activeKeyFor` mapping for `/multi-agent` and unused strings |
| `POST /pulls/:id/multi-agent-run` | Build | Named in an unused contract comment |
| Linking agent runs to a multi-run | Build | `multi_agent_runs` table exists with no link from `agent_runs` |
| Parallel runs with a limit of 4, `queued` status | Build | Runs are sequential |
| Diff, PR Intent and project-context reader prepared once per launch | Reuse | `ReviewRunExecutor.executeRuns` |
| One agent's failure does not stop the others | Reuse | try/catch per agent in `executeRuns` |
| Cancellation that stops queued and running agents | Build | `RunBus.complete` clears the cancel flag, so a cancel does not stop model calls |
| Results read (columns, clusters, takes, totals) | Build | Unused `MultiAgentRun`, `AgentColumn`, `Conflict` contracts |
| Finding clustering | Build | Only the ADR-0001 overlap rule for eval scoring |
| "Where agents disagree" | Build | None |
| Time and cost estimates | Build | `GET /agents` has a 7-day average cost only |
| Live status per agent, live log, trace drawer | Reuse (new page uses them) | SSE `GET /runs/:id/events`, `LiveLogStream`, `RunTraceDrawer` |
| Findings removed by the grounding gate, in the trace and drawer | Build | Engine returns them; the server does not save them |
| Findings removed by the out-of-scope and repeated-critical filters | Build | Engine removes them silently |
| Failure reason saved and shown | Build | Only "Review failed" is saved |
| Cancel per column and "Cancel all" on the results page | Build, reuses `POST /runs/:id/cancel` | Cancel exists only on the PR page |
| MCP counts `queued` as active | Build | MCP reads an unknown status as `unknown` |
| Tokens and cost in the trace drawer | Reuse | `TraceBody` |
| Accept, Dismiss, "Turn into eval case" on one finding | Reuse | `FindingCard`, `POST /findings/:id/(accept\|dismiss)` |
| Accept or Dismiss on a cluster | Build | None |
| `POST /pulls/:id/review` unchanged | Reuse | MCP `startReview` |

## Acceptance criteria (EARS)

### Launch

- AC-1 [Build]: WHEN the client sends `POST /pulls/:id/multi-agent-run` with
  `agent_ids` naming one or more agents of the workspace, the system shall
  create one multi-run for that pull request and one agent run per distinct
  agent linked to it, and answer with the multi-run id, the pull request id,
  and per agent its run id, agent id, agent name and status, before any agent
  run finishes. (Source: US-4. Verify: integration.)
- AC-2 [Build]: WHEN `agent_ids` holds exactly one agent, the system shall
  still create a multi-run with one agent run. (Source: US-11. Verify:
  integration.)
- AC-3 [Build]: IF `agent_ids` is missing, empty or holds more than 50
  values, THEN the system shall answer 400 with code `invalid_run_request`
  before any query and create no multi-run and no agent run. (Source: US-4. Verify: integration.)
- AC-4 [Build]: IF any value in `agent_ids` is not the id of an agent of the
  workspace, including a value that is not a UUID, THEN the system shall
  answer 404 "Agent not found" and create no multi-run and no agent run.
  (Source: US-4. Verify: integration.)
- AC-5 [Build]: WHEN `agent_ids` names the same agent more than once, the
  system shall create one agent run for it. (Source: US-4. Verify:
  integration.)
- AC-6 [Build]: IF the pull request does not exist in the workspace, THEN the
  system shall answer 404 "Pull request not found" and create no multi-run.
  (Source: US-4. Verify: integration.)
- AC-7 [Reuse]: WHEN `agent_ids` names a disabled agent, the system shall run
  it like an enabled agent. (Source: US-1. Verify: integration.)
- AC-8 [Build]: The system shall answer a client that sends more than 10
  `POST /pulls/:id/multi-agent-run` requests in one minute with 429 and start
  no run for the extra requests. (Source: US-4. Verify: integration.)
- AC-9 [Reuse]: WHEN the client sends `POST /pulls/:id/review` with `agentId`
  or `all: true`, the system shall keep the current request and response
  shape and create no multi-run. (Source: US-12. Verify: integration.)

### Execution

- AC-10 [Reuse]: WHEN a launch starts, the system shall load the pull request
  diff, prepare the PR Intent and prepare the project-context reader once for
  all its agent runs, before any agent starts its review. (Source: US-3.
  Verify: integration.)
- AC-11 [Build]: WHILE a launch has agent runs waiting, the system shall
  review up to 4 of its agent runs at the same time and start the next
  waiting agent run, in the order of the request, as soon as a running one
  ends. This applies to every launch, including `POST /pulls/:id/review` with
  `all: true`. (Source: US-3. Verify: integration.)
- AC-12 [Build]: WHILE an agent run waits for a free slot, the system shall
  report its status as `queued` in every run read and in its live log, and
  report `running` once its review starts. (Source: US-5. Verify:
  integration.)
- AC-13 [Reuse]: IF one agent run of a launch fails, THEN the system shall
  record it as `failed` and let every other agent run of the launch continue
  to its own end. (Source: US-6. Verify: integration.)
- AC-14 [Reuse]: IF loading the pull request diff fails, THEN the system
  shall record every agent run of the launch as `failed` with the error
  "Failed to load PR diff". (Source: US-6. Verify: integration.)
- AC-15 [Build]: WHEN the user cancels a `queued` agent run, the system shall
  record it as `cancelled` and never start its review or any model call for
  it. (Source: US-6. Verify: integration.)
- AC-16 [Build]: WHEN the user cancels a `running` agent run, the system shall
  start no further model call for it after the cancel request, record it as
  `cancelled`, save no review for it, and let the other agent runs continue.
  The tokens and cost of the model calls that already returned are saved with
  the run; the same holds for a run that fails while running (the first
  attempt before an adapter's schema repair is not counted).
  (Source: US-6. Verify: integration.)
- AC-17 [Build]: WHEN the API starts and finds agent runs left `queued` or
  `running` by an earlier process, the system shall record them as `failed`.
  (Source: US-6. Verify: integration.)

### Results read

- AC-18 [Build]: WHEN the client requests a multi-run by id, the system shall
  return the pull request number and title, the launch time, one column per
  agent run of the multi-run (agent name, provider, model, status, verdict,
  score, summary, duration, tokens in and out, cost and cost source, and its
  findings), the finding clusters with their takes, and the totals. (Source:
  US-4. Verify: integration.)
- AC-19 [Build]: IF the requested multi-run does not exist in the workspace or
  its id is not a UUID, THEN the system shall answer 404. (Source: US-4.
  Verify: integration.)
- AC-20 [Build]: WHEN every agent run of a multi-run has ended, the system
  shall report as totals the wall time from the launch to the end of the last
  agent run, the sum of tokens in and of tokens out, and the sum of the known
  agent run costs plus the launch's shared PR Intent cost counted once, marked
  partial when any agent run that reached a model call has an unknown cost.
  (Source: G-8. Verify: integration.)
- AC-21 [Build]: WHILE any agent run of a multi-run is `queued` or `running`,
  or was cancelled while running and has not yet saved its duration, tokens
  and cost, the system shall report the multi-run as in progress, with no
  wall time and with totals over the ended agent runs only. The runner saves
  them after the model call in flight returns. A `queued` agent run cancelled
  before it started ends at once. WHEN the API starts and finds a cancelled
  agent run whose runner never saved, the system shall end it, leaving its
  tokens and cost unknown. (Source: US-5. Verify: integration.)
- AC-22 [Build]: WHEN the client asks for the latest multi-run of a pull
  request, the system shall return the id of its newest multi-run, or 404
  when the pull request has none. (Source: US-4. Verify: integration.)

### Clustering

- AC-23 [Build]: The system shall place findings saved by the agent runs of
  one multi-run in the same cluster exactly when the clustering rule connects
  them, directly or through other findings, and shall consider no finding of
  another run. (Source: US-7. Verify: unit.)
- AC-24 [Build]: The system shall treat two titles as similar when the
  Jaccard similarity of their word sets is at least 0.5, where words are the
  lowercase runs of letters and digits that are at least 3 characters long;
  for example "Retry-After header omitted on 429" and "429 response missing
  Retry-After header" share 4 of 7 words (0.57) and are similar. (Source:
  US-7. Verify: unit.)
- AC-25 [Build]: The system shall compute clusters from the saved findings on
  every read, store no cluster, and return every original finding in its
  cluster with its agent, agent run, severity, category, title, file, line
  range, rationale, suggested fix, confidence and action status. A saved
  finding that no longer fits the read contract is left out of the read with
  a server warning instead of failing it. (Source: G-4. Verify:
  integration.)
- AC-26 [Build]: The system shall give each cluster the highest severity of
  its findings, the title of a finding with that severity (the first agent in
  the multi-run's order wins a tie, then the lowest start line), its file,
  and the smallest line range that covers all its findings. (Source: US-7.
  Verify: unit.)

### Disagreements

- AC-27 [Build]: The system shall give every agent of the multi-run, and no
  other agent, one take per cluster: the highest severity among its findings
  in the cluster; `did not flag` when its run is `done` with no finding in
  the cluster; `failed` when its run is `failed` or `cancelled`; or `pending`
  while its run is `queued` or `running`. (Source: US-8. Verify: unit.)
- AC-28 [Build]: The system shall mark a cluster as a conflict when at least
  one take is a severity and at least one take is `did not flag`, or when the
  severity takes differ. (Source: US-8. Verify: unit.)

### PR page

- AC-29 [Build]: WHEN the user opens Run Review on the PR page, the system
  shall show "Pick agents to run" with a checkbox for every agent of the
  workspace, disabled agents marked "disabled", enabled agents checked, each
  agent's time estimate or no estimate, a Clear action, a
  "Run multi-agent review (N)" button where N is the number of checked agents,
  and a "Configure agents…" link to the Agents page. (Source: US-1. Verify:
  unit.)
- AC-30 [Build]: WHILE no agent is checked in the picker, the system shall
  disable "Run multi-agent review". (Source: US-1. Verify: unit.)
- AC-31 [Build]: WHEN the user clicks "Run multi-agent review (N)" in the
  picker, the system shall start a multi-run with the checked agents in
  their listed order and open that multi-run's results page. (Source: US-1.
  Verify: unit.)
- AC-32 [Reuse]: WHERE the pull request is merged or closed, the picker shall
  show the existing merged warning and still allow the launch. (Source:
  US-1. Verify: unit.)
- AC-33 [Build]: WHEN the pull request has at least one multi-run, the PR
  page shall show a link to the results page of its latest multi-run.
  (Source: US-4. Verify: unit.)
- AC-34 [Build]: IF the workspace has no agents, THEN the picker shall show
  "No agents yet" with a link to the Agents page and no run button. (Source:
  US-1. Verify: unit.)

### Configure run

- AC-35 [Build]: The sidebar shall show a "Multi-Agent Review" item that opens
  the Configure run page and is marked active on the Configure run and
  results pages. (Source: US-2. Verify: e2e.)
- AC-36 [Build]: WHEN the user opens Configure run, the system shall show
  step 1 "Pull request" with a picker of the active repository's pull
  requests and step 2 "Agents to run". (Source: US-2. Verify: e2e.)
- AC-37 [Build]: WHILE no pull request is picked on Configure run, the system
  shall show "Pick a pull request first" in step 2 and disable the run button.
  (Source: US-2. Verify: e2e.)
- AC-38 [Build]: WHEN a pull request is picked on Configure run, the system
  shall list every agent of the workspace as a checkbox card with its name,
  its description, its time and cost estimate or "no estimate", disabled
  agents marked "disabled", enabled agents checked, and a "Select all"
  action that checks the enabled agents only; a disabled agent stays
  selectable by hand. (Source: US-2. Verify: unit.)
- AC-39 [Build]: WHILE a pull request and at least one agent are picked, the
  system shall enable "Run multi-agent review (N)" and show next to it the
  estimated total time, the estimated total cost and the word "parallel";
  WHILE more than 50 agents are checked, the button (here and in the PR page
  picker) shall be disabled with the message "Pick at most 50 agents for one
  run". (Source: US-2. Verify: unit.)
- AC-40 [Build]: WHEN the user clicks "Run multi-agent review (N)" on
  Configure run, the system shall start a multi-run with the picked pull
  request and checked agents and open its results page. (Source: US-2.
  Verify: unit.)
- AC-41 [Build]: IF the active repository has no pull requests, or the
  workspace has no agents, THEN Configure run shall show an empty state that
  says so, with a link to the Pull Requests or Agents page, and a disabled
  run button. (Source: US-2. Verify: unit.)

### Estimates

- AC-42 [Build]: The system shall estimate an agent's time as the median
  duration of its last 10 `done` studio agent runs (`source = local`) in the
  workspace, on any pull request, and its cost as the median cost of those of
  the 10 runs whose cost is known; runs from CI (`source = ci`) do not count,
  and the median of an even count is the mean of the two middle values.
  (Source: G-7. Verify: integration.)
- AC-43 [Build]: IF an agent has no `done` agent run, THEN the system shall
  show "no estimate" for it, and IF none of its last 10 `done` runs has a
  known cost, THEN the system shall show its time estimate without a cost.
  (Source: G-7. Verify: unit.)
- AC-44 [Build]: The system shall estimate a launch's total time by starting
  the picked agents that have a time estimate, in listed order, on 4 slots,
  each on the first slot that becomes free, and taking the moment the last
  one ends; and its total cost as the sum of their cost estimates, without
  the shared PR Intent cost. (Source: G-7. Verify: unit.)
- AC-45 [Build]: IF some picked agents have no estimate, THEN the system shall
  show the totals over the others and say how many agents are not included,
  and IF none has an estimate, THEN it shall show "no estimate". (Source:
  G-7. Verify: unit.)

### Results page

- AC-46 [Build]: The system shall give each multi-run a results page at its
  own address that shows the pull request number and title, "N selected
  agents · parallel", the totals of AC-20 or "in progress", a Configure run
  link, a "Cancel all" action while any agent run is `queued` or `running`,
  and a Columns / Tabs switch. (Source: US-4. Verify: unit.)
- AC-76 [Build]: The system shall open the results page in the mode the user
  last chose in this browser, and in Columns when the user has not chosen
  one yet. (Source: US-4. Verify: unit.)
- AC-47 [Build]: WHILE the Columns mode is shown, the system shall show one
  column per agent run with the agent name, status, duration, cost, score
  ring once `done`, its own findings (severity, title, file and line), the
  number of findings and a "View trace" link. (Source: US-5. Verify: unit.)
- AC-48 [Build]: WHILE an agent run is `queued` or `running`, the system shall
  show its status in its column, and in its agent tab, and change it without
  a page reload within 5 seconds of the change on the server; its live log is
  available through "View trace" (AC-50). (Source: US-5. Verify: unit.)
- AC-49 [Build]: WHEN an agent run ends, the system shall show its final
  status, score, duration, cost and findings, and the updated clusters and
  takes, within 5 seconds and without a page reload. (Source: US-5. Verify:
  unit.)
- AC-50 [Reuse]: WHEN the user clicks "View trace" for an agent run, the
  system shall open the run trace drawer for that run, with its live log
  while it runs and its saved trace once it ended. (Source: US-5. Verify:
  unit.)
- AC-51 [Build]: The system shall mark each finding that shares a cluster
  with another agent's finding with "Also found by" and the names of those
  agents, in the Columns mode and in the agent tabs. (Source: US-7. Verify:
  unit.)
- AC-52 [Build]: WHILE the Tabs mode is shown, the system shall show a first
  tab "All findings" with the number of clusters, then one tab per agent run
  with the agent name and score. (Source: US-7. Verify: unit.)
- AC-53 [Build]: WHILE the "All findings" tab is open, the system shall list
  each cluster once with its severity, title, file and line range, and one
  chip per agent that has a finding in it, and expand it to each original
  finding with its agent, severity, title, rationale, suggested fix and
  confidence. (Source: US-7. Verify: unit.)
- AC-54 [Build]: WHILE an agent tab is open, the system shall show the
  agent's score, summary, duration and cost with a "View trace" link, and its
  findings as cards with confidence, rationale, suggested fix, and the
  actions Accept, Dismiss and "Turn into eval case". (Source: US-9. Verify:
  unit.)
- AC-55 [Build]: WHEN the user clicks Accept or Dismiss on a cluster in "All
  findings", the system shall apply that action to every original finding of
  the cluster and show the new status on the cluster and on each original in
  every mode. (Source: US-9. Verify: unit.)
- AC-56 [Build]: IF the action fails for some originals of a cluster, THEN
  the system shall show an error and the actual status of each original.
  (Source: US-9. Verify: unit.)
- AC-57 [Build]: WHILE the originals of a cluster have different action
  statuses, the system shall show the cluster's status as "mixed" with the
  count per status. (Source: US-9. Verify: unit.)
- AC-58 [Reuse]: WHEN the user clicks Accept or Dismiss on a finding in a
  column or an agent tab, the system shall apply the action to that finding
  only. (Source: US-9. Verify: unit.)
- AC-59 [Reuse]: The system shall offer "Turn into eval case" on each
  original finding, for the finding's own agent, under the rules of
  SPEC-2026-12-13-eval-pipeline. (Source: US-9. Verify: unit.)
- AC-60 [Build]: The system shall show no Learn and no "Reply to author"
  action on the results page. (Source: US-9. Verify: unit.)

### Where agents disagree

- AC-61 [Build]: The results page shall show, in both modes, a "Where agents
  disagree" block that lists each cluster as its file and first line and its
  title, with one cell per agent of the multi-run showing its take as the
  severity, "did not flag", "failed" or "pending", and no explanation text.
  (Source: US-8. Verify: unit.)
- AC-62 [Build]: The block shall have a "Show only conflicts" switch that is
  off when the page opens; WHILE it is on, the system shall list only
  conflicts. (Source: US-8. Verify: unit.)
- AC-63 [Build]: IF the block has nothing to list, THEN the system shall show
  "No disagreements" while the switch is on, or "No findings" while it is
  off. (Source: US-8. Verify: unit.)

### Trace

- AC-64 [Build]: WHEN the review engine removes a finding the model returned,
  it shall report the finding with the filter that removed it (`grounding`,
  `out_of_scope` or `repeated_critical`) and a reason: for `grounding` the
  gate's reason, for `out_of_scope` that the finding is outside the PR
  Intent's scope, and for `repeated_critical` the title of the earlier
  critical finding it repeats. (Source: US-10. Verify: unit.)
- AC-77 [Build]: WHEN an agent run's review returns, the system shall save in
  its trace every removed finding with its filter, reason, file, line range,
  title and severity, also when the run then fails or is cancelled.
  (Source: US-10. Verify: integration.)
- AC-65 [Build]: WHEN the user opens the trace of an agent run, the drawer
  shall show tokens in and out, the cost with its source, the grounding
  summary, and the list of removed findings grouped by filter with their
  reasons, or "No findings removed". (Source: US-10. Verify: unit.)
- AC-66 [Build]: IF a trace was saved without the removed list, THEN the
  system shall read it without an error and the drawer shall show the
  grounding summary only. (Source: US-10. Verify: unit.)

### Measurement

- AC-67 [Build]: WHEN the same pull request is reviewed by one agent and then
  by three agents, each as a multi-run, the system shall report for each
  multi-run its actual wall time, tokens in and out, and cost, and for each
  agent run its duration, tokens and cost; the maintainer records these
  numbers in this spec's `verification.md` with no target ratio. (Source:
  US-11. Verify: manual.)

### Deleted runs

- AC-68 [Build]: IF an agent run of a multi-run has been deleted, THEN the
  system shall leave it out of the multi-run's columns, takes and totals.
  (Source: US-4. Verify: integration.)

### Cancel from the results page

- AC-69 [Build]: WHILE an agent run is `queued` or `running`, its column and
  its agent tab shall show a Cancel action; WHEN the user clicks it, the
  system shall cancel that agent run as in AC-15 and AC-16 through the
  existing run cancel request. (Source: US-6. Verify: unit.)
- AC-70 [Build]: WHEN the user clicks "Cancel all", the system shall cancel
  every `queued` and `running` agent run of the multi-run, and leave its
  ended agent runs unchanged. (Source: US-6. Verify: unit.)

### Failure reason

- AC-71 [Build]: IF an agent run fails, THEN the system shall save as its
  error one reason from this fixed list, with the provider's HTTP status
  added when known: "Provider API key missing", "Provider rejected the API
  key", "Insufficient provider credit", "Provider rate limit reached",
  "Provider unavailable or timed out", "Model answer did not match the review
  format", "Failed to load PR diff", "Interrupted by an API restart",
  "Review failed" (any other error). (Source: US-6. Verify: unit.)
- AC-72 [Build]: The system shall never put into a failure reason an API key,
  a request or response body, prompt text, diff text, or any other text
  taken from the provider's answer. (Source: US-6. Verify: unit.)
- AC-73 [Build]: WHEN the results page shows a `failed` agent run, its column
  and its agent tab shall show the failure reason. (Source: US-6. Verify:
  unit.)
- AC-74 [Build]: WHEN the API marks agent runs left `queued` or `running` as
  `failed` at start (AC-17), the system shall save "Interrupted by an API
  restart" as their error. (Source: US-6. Verify: integration.)

### MCP

- AC-75 [Build]: WHEN the API reports an agent run as `queued`, the MCP server
  shall treat it as an active run, like `running`: it shall not start the
  same agent on the same pull request again and shall report the run as still
  running. (Source: US-13. Verify: unit.)

## Edge cases

- **Shared preparation fails**: every agent run of the launch fails with
  "Failed to load PR diff" (AC-14). The results page shows every column
  failed, no clusters, and "No findings" in the disagreement block.
- **PR Intent classification fails**: the agents run without the Intent, as
  today (`ReviewRunExecutor.executeRuns`, the `unavailableIntent` fallback).
- **Every agent fails**: totals show the known costs, marked partial where
  needed; the disagreement block shows "No findings".
- **Provider out of credit**: parallel agent runs that use the same provider
  can fail together (HTTP 402 on OpenRouter). Each fails on its own, as in
  AC-13.
- **More than 4 agents**: the fifth and later agents show `queued` until a
  slot frees (AC-11, AC-12). The estimate accounts for the 4 slots (AC-44).
- **One agent**: a valid multi-run (AC-2). Every cluster has one take, so no
  cluster is a conflict.
- **Same agent twice in a request**: one agent run (AC-5).
- **Two findings of the same agent in one cluster**: one author chip; both
  originals are listed when the cluster is expanded.
- **A cluster joined through a third finding**: A and C do not match each
  other but both match B; all three are one cluster (AC-23).
- **Agent run cancelled before it started**: its take is `failed` and it adds
  no cost (AC-15, AC-27).
- **Server restart during a multi-run**: queued and running agent runs become
  `failed` at start (AC-17); finished agent runs keep their results.
- **Page reload or second tab during a run**: statuses come from the server,
  so the page resumes from the current state; live log lines are replayed
  from the event buffer while the API process still holds them.
- **Agent deleted after the run**: the column shows the agent name saved in
  the run's trace, and "Deleted agent" when no trace exists.
- **Agent run deleted from the PR history**: its column disappears and it is
  left out of takes and totals (AC-68). A multi-run whose agent runs were all
  deleted shows no columns and "No findings".
- **"Cancel all" while some agent runs already ended**: only `queued` and
  `running` agent runs are cancelled (AC-70).
- **Cancel request that arrives after the run ended**: the run keeps its
  final status, as today.
- **Pull request deleted**: its multi-runs are deleted with it (existing
  cascade on `multi_agent_runs.pr_id`); the results address answers 404.
- **Agent edited during a run**: the run keeps the configuration captured at
  launch (`server/src/modules/reviews/repository/run.repo.ts`,
  `snapshotRunSkills`).
- **Long titles, paths and agent names**: truncated in columns, chips and
  tabs, with the full text on hover and in the expanded original.
- **Many agents in Columns mode**: columns keep a minimum width and the row
  scrolls horizontally.
- **Old traces**: traces saved before this feature have no removed list
  (AC-66).
- **Old failed runs**: runs that failed before this feature keep "Review
  failed" as their reason.
- **A finding removed by the gate never reaches the later filters**: each
  removed finding appears once, under the first filter that removed it
  (AC-64).
- **Failure with an unclassified error**: the reason is "Review failed"
  (AC-71); the full error stays in the API log only where it is logged
  today.

## Non-functional

- **Concurrency**: at most 4 agent runs of one launch review at the same
  time. Several launches on different pull requests are not limited
  together.
- **Database connections**: a launch at the limit must not hold more
  connections than the pool allows (max 10); finishing a run uses one
  connection.
- **Cost**: the feature adds no model call. Each agent run makes the same
  review calls as a single-agent run, and the diff and the PR Intent are
  prepared once per launch.
- **Rate limit**: 10 launches per minute on `POST /pulls/:id/multi-agent-run`
  (AC-8), like `POST /pulls/:id/review`.
- **Clustering cost**: clustering compares pairs of findings in the same
  file. A results read of a multi-run with 500 findings answers within 1
  second on the local stack.
- **Live update latency**: final status within 5 seconds of an agent run's
  end (AC-49).
- **Compatibility**: `POST /pulls/:id/review`, `GET /agents` field
  `stats_7d.avg_cost_usd` and the run trace stay readable by the MCP server
  and by older saved data. New trace fields and the new review-result field of
  reviewer-core are optional, so `agent-runner/` needs no change.
- **Accessibility**: checkboxes, the mode switch, tabs and the "Show only
  conflicts" switch are native controls that work with the keyboard.

## Inputs (provenance)

- Agents with name, description, model and enabled flag:
  [reused: agents list] (`server/src/modules/agents/service.ts`,
  `AgentsService.list`; `client/src/lib/hooks/agents.ts`, `useAgents`).
- Pull requests of the active repository: [reused: pull request list]
  (`client/src/lib/hooks/core.ts`, `usePulls`;
  `client/src/lib/repo-context.tsx`, `useActiveRepo`).
- Shared diff, PR Intent and project-context reader, and per-agent failure
  isolation: [reused: review run executor]
  (`server/src/modules/reviews/run-executor.ts`,
  `ReviewRunExecutor.executeRuns`).
- Each agent's review, findings, score and grounding result: [reused: review
  engine] (`reviewer-core/src/review/run.ts`, `reviewPullRequest`).
- Findings removed by the grounding gate, with reasons: [reused: grounding
  gate] (`reviewer-core/src/grounding.ts`, `groundFindings`, returned as
  `ReviewRunResult.dropped` in `reviewer-core/src/review/run.ts`); saving them
  in the trace is Build.
- Findings removed by the out-of-scope and repeated-critical filters: the
  filters exist (`reviewer-core/src/review/run.ts`, `reviewPullRequest`, the
  `ground.kept.filter` step) but report nothing; reporting them is Build.
- Failure reason: today a fixed "Review failed"
  (`server/src/modules/reviews/run-executor.ts`, `runOneAgent`, the `catch`
  block); the classified reason is Build.
- MCP run status mapping: [reused: MCP run reads] (`mcp/src/api/client.ts`,
  `runStatus`; `mcp/src/application/active-run.ts`, the `running` filter;
  `mcp/src/application/findings.ts`, the active-run lookup); mapping `queued`
  is Build.
- Live events with a replay buffer: [reused: run event stream]
  (`server/src/platform/sse.ts`, `RunBus.subscribe`;
  `server/src/modules/reviews/routes.ts`, `GET /runs/:id/events`;
  `client/src/lib/hooks/reviews.ts`, `useRunEvents`).
- Live log view: [reused: live log] (`client/src/vendor/ui/LiveLogStream.tsx`,
  `LiveLogStream`).
- Saved trace with tokens and cost: [reused: run trace]
  (`server/src/modules/reviews/repository/run.repo.ts`, `getRunTrace`;
  `client/src/app/repos/[repoId]/pulls/[number]/_components/RunTraceDrawer/RunTraceDrawer.tsx`,
  `RunTraceDrawer`).
- Agent run status, duration, tokens, cost, cost source, score and launch
  time, also the history behind estimates: [reused: run history]
  (`server/src/db/schema/runs.ts`, `agentRuns`).
- Multi-run row: [reused: multi-run table stub]
  (`server/src/db/schema/runs.ts`, `multiAgentRuns`); linking agent runs to
  it is Build.
- Saved findings and reviews of a pull request: [reused: review read]
  (`server/src/modules/reviews/service.ts`, `ReviewService.reviewsForPull`).
- Accept and Dismiss on one finding: [reused: finding actions]
  (`server/src/modules/reviews/findings.ts`, `actOnFinding`;
  `client/src/lib/hooks/reviews.ts`, `useFindingAction`).
- Finding card with confidence and suggested fix: [reused: finding card]
  (`client/src/app/repos/[repoId]/pulls/[number]/_components/FindingCard/FindingCard.tsx`,
  `FindingCard`).
- "Turn into eval case": [reused: SPEC-2026-12-13-eval-pipeline]
  (`client/src/app/repos/[repoId]/pulls/[number]/_components/FindingCard/FindingCard.tsx`,
  `TurnIntoEvalCaseButton`).
- Shared PR Intent cost of a launch: [reused: PR Intent]
  (`server/src/modules/reviews/application/prepare-intent.ts`, the `trace`
  with `cost_usd` that every run trace of the launch carries as `intent`).
- Cancel request: [reused: run cancel]
  (`server/src/modules/reviews/service.ts`, `ReviewService.cancelRun`;
  `server/src/platform/sse.ts`, `RunBus.cancel`, `RunBus.isCancelled`); the
  flag that `RunBus.complete` clears is fixed as Build.
- Stale run sweep at start: [reused: stale run reaper]
  (`server/src/modules/reviews/repository/run.repo.ts`,
  `reapStaleRunningRuns`); covering `queued` is Build.
- Merged pull request warning in the picker: [reused: run review menu]
  (`client/src/app/repos/[repoId]/pulls/[number]/_components/RunReviewDropdown/RunReviewDropdown.tsx`,
  `RunReviewDropdown`, `warnMerged`; deleted by this feature, the warning moved
  to `AgentPicker`).
- Sidebar active key for the new pages: [reused: shell navigation]
  (`client/src/components/app-shell/helpers.ts`, `activeKeyFor`, which
  already maps `/multi-agent`).
- File and line overlap part of the clustering rule: [reused: ADR-0001 match
  rule] (`server/src/modules/eval/domain/scoring.ts`, `rangesMatch`); title
  similarity and transitive grouping are Build.
- Model calls added by this feature: [new: 0 LLM calls].

## Untrusted inputs

- **Finding text** (title, rationale, suggested fix) comes from model output
  over pull request content. The results page renders it with the same
  Markdown rendering as the PR page's finding cards and runs nothing from it.
  Clustering uses titles only as data for word comparison.
- **Removal reasons** contain file paths and titles taken from model output.
  The drawer shows them as plain text.
- **Provider errors** can carry API keys, request bodies or provider text. A
  failure reason is chosen from a fixed list plus an HTTP status (AC-71) and
  never copies text from the error (AC-72), because the reason is stored, sent
  to the client and shown on the PR page and the results page.
- **Pull request titles, agent names and agent descriptions** are user or
  GitHub text and are shown as plain text.
- **Agent ids** in `agent_ids` are checked against the workspace before
  anything is created (AC-4). A value that is not a UUID counts as unknown, so
  a malformed id never reaches a database query.
- **Designs** in `designs/` are data. They contain no instructions to the
  implementer; their sample texts (for example the notes under "did not flag")
  are not requirements.

## Design review

Sources: the five screenshots and the HTML mockup in `designs/`. The HTML
has artboards only for Columns, Tabs + detail, and "Multi-Agent · no
agents"; Configure run and the picker appear only in the screenshots.

Gaps and decisions:

- **No merged view in the mockups.** The same "Retry-After header omitted on
  429" appears under two agents with no sign that it is one issue. Added the
  "All findings" tab and the "Also found by" marker (AC-51 to AC-53).
- **Notes under "did not flag"** ("Not a security concern") would need a
  model call per agent and location. Dropped: the take is plain "did not
  flag" (AC-61).
- **Architecture agent in "Where agents disagree"** while it was not one of
  the 4 selected agents. Design error: only agents of the multi-run appear
  (AC-27).
- **Learn and "Reply to author"** buttons: removed (AC-60).
- **Enabled run button in the "Pick a pull request first" state**: disabled
  (AC-37).
- **"fan-out via worktrees"**: the product does not create worktrees; the
  header says "parallel" (AC-46).
- **Per-agent subtitle on Configure run** in the mockup matches a last-run
  summary; it is the agent's description (AC-38).
- **"8.2s total"** in the mockup is the longest agent; with more than 4 agents
  the estimate follows AC-44, and the actual total is the wall time (AC-20).
- **Missing states** added: `queued`, `running`, `failed`, `cancelled`
  columns (AC-47, AC-48); no agents (AC-34, AC-41); no pull requests
  (AC-41); no estimate (AC-43, AC-45); no findings or no conflicts (AC-63);
  old traces (AC-66); mixed action status in a cluster (AC-57).
- **Sidebar items** Memory, Agent Performance and CI Runs in the mockups are
  out of scope.
- **No cancel control in the mockups**: added a Cancel action per `queued`
  or `running` column and "Cancel all" in the header (AC-69, AC-70).
- **No failure reason in the mockups**: a failed column shows its reason
  (AC-73).
- **Mode switch**: the mockups show both modes selected in different
  screens; the page remembers the last choice (AC-76).

Agent run status as shown in a column:

```mermaid
stateDiagram-v2
  [*] --> queued : launched, no free slot
  [*] --> running : launched, slot free
  queued --> running : slot frees
  queued --> cancelled : user cancels
  queued --> failed : diff load fails or API restarts
  running --> done : review saved
  running --> failed : error or API restart
  running --> cancelled : user cancels
  done --> [*]
  failed --> [*]
  cancelled --> [*]
```

## Module interactions

Modules: the studio client (PR page picker, Configure run page, results
page), the reviews module of the server (launch, executor, run reads, finding
actions, trace), a multi-run service in the server (launch, results read,
clustering, takes, totals, estimates), the review engine in
`reviewer-core` (one additive result field), and the MCP server (reads the
`queued` status).

```mermaid
sequenceDiagram
  participant UI as Studio client
  participant MR as Multi-run service
  participant EX as Review executor
  participant ENG as Review engine
  participant BUS as Run event bus
  UI->>MR: POST /pulls/:id/multi-agent-run with agent_ids
  MR->>MR: check pull request and agents, create multi-run and agent runs
  MR-->>UI: multi-run id and runs with status
  MR->>EX: start launch in background
  EX->>EX: load diff, Intent and reader once
  loop each agent, at most 4 at a time
    EX->>BUS: status and log events
    EX->>ENG: review with shared diff and Intent
    ENG-->>EX: findings, usage, removed findings
    EX->>EX: save review, run and trace with removed list
  end
  UI->>BUS: GET /runs/:runId/events per agent run
  BUS-->>UI: live events with replay
  UI->>MR: GET /multi-agent-runs/:id while in progress
  MR-->>UI: columns, clusters with takes, totals
```

Contracts (shapes, not code):

- `POST /pulls/:id/multi-agent-run`
  - Request: `{ agent_ids: string[] }`, 1 to 50 ids (`MultiRunLaunchRequest`,
    `.min(1).max(50)`).
  - Response 200: `{ id, pr_id, runs: [{ run_id, agent_id, agent_name, status }] }`,
    `status` is `queued` or `running`.
  - Errors: 400 `invalid_run_request` (AC-3, also above 50 ids), 404 agent (AC-4), 404 pull
    request (AC-6), 429 (AC-8).
- `GET /multi-agent-runs/:id`
  - Response 200: `{ id, pr_id, pr_number, pr_title, ran_at, in_progress,
    agent_count, totals: { wall_time_ms | null, tokens_in, tokens_out,
    cost_usd | null, cost_partial }, columns: [...], clusters: [...] }`.
  - Column: `{ run_id, agent_id | null, agent_name, provider, model, status,
    verdict | null, score | null, summary | null, duration_ms | null,
    tokens_in | null, tokens_out | null, cost_usd | null, cost_source | null,
    error | null, findings: [finding] }`; `error` is the failure reason of
    AC-71.
  - Cluster: `{ key, file, start_line, end_line, severity, title,
    findings: [finding with agent_id, run_id], takes: [{ agent_id,
    agent_name, take }], conflict }`; `take` is a severity, `did_not_flag`,
    `failed` or `pending`. `key` is stable for the same set of findings.
  - The unused `MultiAgentRun`, `AgentColumn`, `Conflict` and `ConflictTake`
    contracts in `contracts/observability.ts` are replaced by this shape.
  - Errors: 404 (AC-19).
- `GET /pulls/:id/multi-agent-runs/latest`: 200 `{ id }`, or 404 (AC-22).
- `GET /agents`: each item gains optional `estimate: { duration_ms | null,
  cost_usd | null, runs_used }`; `stats_7d` is unchanged for the MCP server.
- Agent run status in `GET /pulls/:id/runs`, `GET /pulls/:id/runs/active` and
  the multi-run read gains `queued`.
- Review engine result (reviewer-core to server): besides the kept findings
  and the existing grounding `dropped` list, an optional list of findings
  removed by the out-of-scope and repeated-critical filters, each with its
  filter and reason (AC-64).
- Run trace: optional `removed_findings: [{ filter, file, start_line,
  end_line, title, severity, reason }]`, `filter` is `grounding`,
  `out_of_scope` or `repeated_critical`; traces without it stay valid
  (AC-66).
- Agent run `error` in `GET /pulls/:id/runs` and the multi-run read: the
  failure reason of AC-71.
- Cancel: the per-column Cancel and "Cancel all" use the existing
  `POST /runs/:id/cancel`, once per agent run (AC-69, AC-70).
- Finding actions: Accept and Dismiss on a cluster use the existing
  `POST /findings/:id/accept` and `POST /findings/:id/dismiss` once per
  original finding (AC-55, AC-56).
- MCP: the run status read from `GET /pulls/:id/runs` maps `queued` to an
  active run (AC-75).
- `POST /pulls/:id/review`: unchanged (AC-9).
- Results page addresses: `/multi-agent-review` (Configure run) and
  `/multi-agent-review/<multi-run id>` (results).

## [NEEDS CLARIFICATION: ...]

None.
