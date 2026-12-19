# Spec: Export to CI

Spec ID: SPEC-2026-12-17-export-to-ci
Status: approved
Supersedes: none

## Problem and why

An engineer tunes a reviewer agent in DevDigest (prompt, model, skills, the
"Fail CI on" gate) and runs it by hand on pull requests in the studio. To
review every pull request automatically, the same agent has to run where pull
requests happen: in the repository's GitHub Actions. Today nothing connects the
two. The contracts, the `ci_installations` and `ci_runs` tables, the
`agent_runs.source` column, the step indicator component and the UI texts
exist, but no server module, page, or agent tab uses them, and the review
runner lives outside this repository.

This feature adds the simplest path that works end to end. A four-step Export
wizard (Target, Preview, Configure, Install) turns one OpenRouter agent into a
set of files: its manifest, its skills, a reserved memory file, the bundled
review runner, and a GitHub Actions workflow with least privilege. The files
reach the repository through a pull request on the branch `devdigest/ci`, or as
a zip the user adds by hand. On every pull request the workflow reviews the
diff, publishes the result as configured, and fails the job when the agent's
gate trips, so a required status check can block the merge. DevDigest later
collects the results itself through the GitHub API, accepts only what GitHub
data confirms, and shows them on a CI Runs page and on the agent's CI tab.
The first version is kept small on purpose; it grows once real use shows what
users need.

## Goals / Non-goals

### Goals

- G-1: An engineer exports one OpenRouter agent to one repository already
  added to DevDigest through the four-step wizard, and installs it either as a
  pull request from the branch `devdigest/ci` (never a direct write to the
  default branch) or as a zip.
- G-2: The exported workflow follows least privilege: it triggers only on
  `pull_request`, grants only `contents: read` and `pull-requests: write`,
  takes `OPENROUTER_API_KEY` only from GitHub Secrets, pins every external
  action to a full commit SHA, and never turns pull request text into shell
  commands. It reviews each pull request with the DevDigest configuration
  already on the base branch, within 15 minutes, and only for the newest
  push. DevDigest refuses to install a workflow that breaks these rules.
- G-3: A CRITICAL finding (or whatever the agent's "Fail CI on" level is)
  fails the job, so the user can make it a required check that blocks the
  merge. On fork pull requests, which get no secrets, the job fails with a
  clear message instead of being skipped.
- G-4: DevDigest collects each CI result itself through the GitHub API,
  accepts it only when GitHub data confirms the repository, the commit SHA, and
  the workflow run, and records it as a CI run and as an `agent_runs` row with
  `source = 'ci'`, linked to the repository, the pull request number, and the
  commit SHA.
- G-5: The user sees every CI run on a CI Runs page, and on the agent's CI tab
  sees in how many repositories the agent is active, the status of its last
  run, the installed workflow version, and the "Fail CI on" setting.
- G-6: No secret value reaches DevDigest, the generated files, logs,
  artifacts, or stored runs.

### Non-goals

- Generators for CircleCI, Jenkins, or a generic CLI. They appear in the
  wizard only as disabled "Coming soon" targets.
- A published marketplace action. The mockup line
  `uses: devdigest/review-action@v1` stays a placeholder and is not in the
  generated workflow.
- Building or changing the agent-runner. It is developed separately and is an
  external dependency of this feature (see
  [Module interactions](#module-interactions)).
- A push ingest endpoint, a per-installation ingest token, webhooks, or a
  GitHub App. Results are pulled (see
  [ADR-0002](../../adr/0002-ci-result-ingest-channel.md)).
- Storing individual CI findings or run traces in DevDigest. A CI run keeps a
  summary (severity counts, cost, duration, verdict, commit SHA, and links to
  the job and the pull request); the findings stay on GitHub.
- Showing CI runs on DevDigest's pull request page or counting them in pull
  request costs. CI runs appear only on the CI Runs page and the agent's CI
  tab. The multi-run service and the PR feed are not changed.
- Giving the CI review repo-intel, project context documents, Intent, blast
  radius, or memory. The CI review gets the diff, the system prompt, and the
  skills only.
- Several DevDigest agents in one repository, a "Remove from CI" action,
  and any workaround that gives fork pull requests access to secrets.
- Filters on the CI Runs page in the first version.
- Limiting an edited workflow to the `pull_request` trigger only. The rules
  in AC-27 apply.
- A separate ADR for bundling the runner into the target repository.
- The Agent Performance page from the designs
  (`designs/n11-agent-performance.jsx`).

## User stories

- US-1: As an engineer, I want to deploy an agent to a repository's GitHub
  Actions through a wizard, so that it reviews every pull request
  automatically with the same review engine as in DevDigest.
- US-2: As an engineer, I want to see the generated files and edit the
  generated workflow before anything is installed, so that I know and control
  what runs in my repository.
- US-3: As an engineer, I want to either open a pull request with the files or
  download them as a zip, so that I can install through review or by hand.
- US-4: As an engineer, I want the agent's page to show in how many
  repositories the agent is active and the status of its last CI run, so that
  I know whether the deployment works.
- US-5: As an engineer, I want to see all CI runs on one page and have a
  CRITICAL finding block the merge through a required check, so that risky
  changes cannot be merged unnoticed.
- US-6: As a repository owner, I want the exported workflow to run with least
  privilege and to keep my keys secret, so that adding DevDigest to CI does
  not weaken my repository's security.

## Acceptance criteria (EARS)

### Eligibility and wizard

- AC-1: The system shall show an "Add to CI" action on the CI tab of the
  agent page. (Source: US-1. Verify: unit.)
- AC-2: IF the agent's provider is not OpenRouter, THEN the system shall
  disable "Add to CI" and show the reason "CI runs only OpenRouter agents.
  Switch this agent's provider to OpenRouter to export it." (Source: US-1.
  Verify: unit.)
- AC-3: WHEN the user selects "Add to CI", the system shall open the Export
  wizard with the steps Target, Preview, Configure, and Install in that order,
  shown by the step indicator, with Back and Continue between steps. (Source:
  US-1. Verify: unit.)
- AC-4: WHILE the wizard shows the Target step, the system shall offer GitHub
  Actions as the only selectable target and show CircleCI, Jenkins, and Generic
  CLI as disabled targets labelled "Coming soon". (Source: US-1. Verify: unit.)
- AC-5: WHILE the wizard shows the Target step, the system shall let the user
  choose the target repository only from the repositories added to DevDigest,
  with the active repository preselected. (Source: US-1, G-4. Verify: unit.)
- AC-6: IF the workspace has no repositories, THEN the system shall show "Add
  a repository first" with a link to the add-repository page and keep Continue
  disabled. (Source: US-1. Verify: unit.)
- AC-7: IF the chosen repository already has a CI installation of a different
  agent, THEN the system shall name that agent, state that installing replaces
  it, and enable Install only after the user confirms the replacement.
  (Source: US-1. Verify: unit.)

### Generated files (Preview)

- AC-8: WHEN the wizard reaches the Preview step, the system shall list the
  files to create: the manifest `.devdigest/agents/<agent-slug>.yaml`, one
  `.devdigest/skills/<skill-slug>.md` per enabled skill linked to the agent in
  link order, an empty `.devdigest/memory.jsonl`, the workflow
  `.github/workflows/devdigest-review.yml`, and the runner bundle under
  `.devdigest/runner/` shown as one read-only entry with its file count and
  total size. (Source: US-2. Verify: integration.)
- AC-9: The system shall generate a manifest that validates against the
  `AgentManifest` contract and carries the agent's name, provider `openrouter`,
  model, system prompt, skill slugs, strategy, and `ci_fail_on` at the time of
  generation. (Source: US-1, G-3. Verify: unit.)
- AC-10: WHILE the wizard shows the Preview step, the system shall let the
  user edit the workflow file and show the manifest, skill, and memory files
  read-only. (Source: US-2. Verify: unit.)
- AC-11: The system shall generate a workflow that triggers only on
  `pull_request` with the event types chosen in Configure, and contains no
  `pull_request_target` trigger. (Source: US-6, G-2. Verify: unit.)
- AC-12: The system shall generate a workflow whose `permissions` are exactly
  `contents: read` and `pull-requests: write` at workflow level, with no
  job-level permissions. (Source: US-6, G-2. Verify: unit.)
- AC-13: The system shall generate a workflow that references
  `OPENROUTER_API_KEY` only as `${{ secrets.OPENROUTER_API_KEY }}` in a step
  environment, and that contains no secret value. (Source: US-6, G-6. Verify:
  unit.)
- AC-14: The system shall generate a workflow in which every external action
  is pinned to a full 40-character commit SHA, the review step runs the bundled
  runner from `.devdigest/runner/` with `node`, and no step uses a DevDigest
  action. The SHA values are verified at implementation (see
  [Non-functional](#non-functional)). (Source: US-6, G-2. Verify: unit.)
- AC-15: The system shall generate a workflow that passes the pull request
  number, head commit SHA, repository, and the "Post results as" choice to its
  steps only through environment variables, and has no `${{ … }}` expression
  inside any `run` script. (Source: US-6, G-2. Verify: unit.)
- AC-16: The system shall generate a workflow that, when the pull request's
  base commit contains the installed DevDigest configuration (`.devdigest/`
  with the manifest and `runner/index.js`, restored from the base commit as in
  AC-63), after the review step and even when that step fails, writes
  `devdigest-run.json` with the commit SHA, repository, and pull request
  number from the GitHub event, and uploads it together with the runner's
  `devdigest-result.json` as the artifact `devdigest-result`. When the base
  commit has no installed configuration, the job skips the review and the
  upload (AC-66). (Source: US-5, G-4. Verify: unit.)
- AC-17: The system shall generate a workflow whose review job has the fixed
  name `DevDigest Review`, and shall show that name in the wizard as the check
  to make required. (Source: US-5, G-3. Verify: unit.)
- AC-18: IF the pull request comes from a fork, or `OPENROUTER_API_KEY` is
  empty in the job, THEN the generated workflow shall fail the job before the
  review with the message "OPENROUTER_API_KEY is not available. GitHub does
  not pass secrets to pull requests from forks. Add the secret under Settings →
  Secrets and variables → Actions, or review this pull request by hand."
  (Source: US-5, G-3. Verify: manual.)
- AC-19: IF the runner bundle is not available to this DevDigest
  installation, THEN the system shall show "Runner bundle not found" in Preview
  and disable Install. (Source: US-1. Verify: integration.)
- AC-20: WHEN the Configure choices change after the workflow was generated,
  the system shall regenerate the workflow and, if the user has edited it,
  ask before discarding the edits. The step order stays Target, Preview,
  Configure, Install. (Source: US-2. Verify: unit.)

### Configure

- AC-21: WHILE the wizard shows the Configure step, the system shall offer the
  triggers `pull_request: opened` and `pull_request: synchronize`, both on by
  default, and `pull_request: reopened`, off by default, and keep Continue
  disabled while none is selected. (Source: US-1. Verify: unit.)
- AC-22: WHILE the wizard shows the Configure step, the system shall offer
  "Post results as" with the options GitHub review (default), PR comment, and
  None (exit code only), and pass the choice to the runner as
  `github_review`, `pr_comment`, or `none`. (Source: US-1. Verify: unit.)
- AC-23: WHILE the wizard shows the Configure step, the system shall explain
  that blocking a merge needs "Fail CI on" (CI tab) and a required status check
  named `DevDigest Review` in a ruleset or branch protection, and shall not
  offer a "Block merge on findings" toggle. (Source: US-5. Verify: unit.)
- AC-24: WHILE the wizard shows the Configure step, the system shall list the
  expected secrets `OPENROUTER_API_KEY` (added by the user) and `GITHUB_TOKEN`
  (provided by GitHub Actions) with the status "check manually" for
  `OPENROUTER_API_KEY`, without querying the repository's secrets. (Source:
  US-6. Verify: unit.)
- AC-25: The system shall never request, read, or store the value of any
  GitHub Actions secret. (Source: US-6, G-6. Verify: integration.)

### Install

- AC-26: WHILE the wizard shows the Install step, the system shall offer
  "Open a PR with these files" (default) and "Download as zip". (Source: US-3.
  Verify: unit.)
- AC-27: IF the workflow text breaks a rule, THEN the system shall refuse
  both install paths, name each broken rule, and keep the user's text. The
  rules are: the text is valid YAML; there is no `pull_request_target`
  trigger; the permissions are exactly `contents: read` and
  `pull-requests: write` with no job-level permissions; every external action
  is pinned to a full 40-character commit SHA; and no `run` script contains a
  `${{ … }}` expression. (Source: US-2, US-6, G-2. Verify: unit.)
- AC-28: WHEN the user installs by pull request, the system shall commit the
  files to the branch `devdigest/ci` created from the repository's default
  branch, open a pull request titled "Add DevDigest CI review" into the
  default branch, and show its link, without committing to the default branch.
  (Source: US-3. Verify: integration.)
- AC-29: WHEN the user installs by pull request and the branch `devdigest/ci`
  already exists, the system shall add a commit on top of it and reuse the
  open pull request from that branch, or open a new one if none is open.
  (Source: US-3. Verify: integration.)
- AC-69: WHEN the user installs by pull request, the system shall delete from
  `.devdigest/agents/` every file the install does not write, so the branch
  holds one agent manifest after another agent's installation is replaced.
  (Source: US-3, runner contract item 2. Verify: unit, integration.)
- AC-30: WHEN the user downloads the zip, the system shall give the browser
  one zip archive with the same paths and contents as the pull request,
  including the edited workflow. (Source: US-3. Verify: integration.)
- AC-31: IF GitHub refuses the commit because the token may not change
  workflow files, THEN the system shall state that the token needs the
  `workflow` scope (classic token) or "Workflows: write" (fine-grained token)
  and offer the zip instead. The fine-grained permission names are verified
  at implementation (see [Non-functional](#non-functional)). (Source: US-3.
  Verify: integration.)
- AC-32: IF no GitHub token is configured, THEN the system shall disable
  "Open a PR with these files" with a link to the API key settings and keep
  "Download as zip" available. (Source: US-3. Verify: unit.)
- AC-33: WHEN an install by pull request or zip succeeds, the system shall
  record one `pending` installation for the repository with the agent, the
  agent's config version, the "Fail CI on" level, the "Post results as"
  choice, the triggers, and the pull request link when there is one, replacing
  any installation of another agent in that repository. (Source: US-1, US-4.
  Verify: integration.)
- AC-34: IF opening the pull request fails for another reason, THEN the
  system shall show GitHub's error, keep the wizard on the Install step with
  the user's edits, and record no installation. (Source: US-3. Verify:
  integration.)

### Collecting results

- AC-35: WHEN the user opens the CI Runs page or selects Refresh on it, the
  system shall collect, with the user's GitHub token, the workflow runs of
  `.github/workflows/devdigest-review.yml` for `pull_request` events from the
  last 30 days, at most the 50 newest per installation, for every
  installation whose repository is added to DevDigest. WHEN the user opens an
  agent's CI tab, the system shall collect the same way for that agent's
  installations only. (Source: US-4, US-5, G-4. Verify: integration.)
- AC-36: The system shall record each GitHub workflow run at most once, keyed
  by its run ID, and update the record when the run changes state, including
  when two collections run at the same time. (Source: G-4. Verify:
  integration.)
- AC-37: WHILE a collected workflow run is queued or in progress, the system
  shall show it with the verdict `running`. (Source: US-5. Verify:
  integration.)
- AC-38: WHEN a workflow run has completed, the system shall download its
  `devdigest-result` artifact and accept it only if all of these hold: the
  archive has at most 64 entries and at most 256 KB uncompressed;
  `devdigest-result.json` validates against `CiResultArtifact`;
  `devdigest-run.json` validates against the CI run metadata contract; the
  metadata's commit SHA equals the run's head SHA reported by GitHub; the
  metadata's repository equals the installation's repository (ignoring case);
  GitHub reports the run in that repository with a head repository that is not
  a fork; and no value in either file matches a secret pattern. (Source: G-4,
  G-6. Verify: integration.)
- AC-39: IF any check in AC-38 fails, or the artifact of a run that GitHub
  does not report as successful is missing, THEN the system shall record the
  run with the verdict `error` and the reason, and store no counts or cost
  from the artifact. A successful run without an artifact is covered by
  AC-67. (Source: G-4. Verify: integration.)
- AC-40: IF GitHub reports the run's head repository as a fork, THEN the
  system shall not download its artifact and shall record the verdict `error`
  with the reason "Fork pull request: secrets are not available". (Source:
  US-5, G-4. Verify: integration.)
- AC-41: WHEN a completed run's artifact is accepted, the system shall set the
  verdict to `blocked` if its severity counts trip the installation's "Fail CI
  on" level, to `passed` if they do not and GitHub reports the run as
  successful, and to `error` otherwise. (Source: US-5, G-3. Verify: unit.)
- AC-42: WHEN a completed run's artifact is accepted, the system shall store a
  CI run with the repository ID, pull request number, commit SHA, agent,
  verdict, counts of CRITICAL, WARNING, and SUGGESTION findings, cost,
  duration, and the links to the GitHub Actions run and the pull request.
  (Source: US-5, G-4. Verify: integration.)
- AC-43: WHEN a completed run's artifact is accepted, the system shall write
  one `agent_runs` row with `source = 'ci'`, the agent, an empty pull request
  link, the cost, the duration, the findings count, and the CI verdict
  (`passed`, `blocked`, or `error`) as its status, so that the pull request
  run history, pull request costs, agent 7-day stats, and skill usage stats,
  which read only linked or `done` rows, stay unchanged. (Source: G-4.
  Verify: integration.)
- AC-44: IF the pull request of a CI run is not imported into DevDigest, THEN
  the system shall store the run with the pull request number only and shall
  not import the pull request. (Source: G-4. Verify: integration.)
- AC-45: IF collection for one repository fails because the token is missing,
  rejected, lacks access to Actions, or the repository is not found, THEN the
  system shall show that repository and the reason on the page that started
  the collection (CI Runs or the CI tab) and still collect the other
  repositories. (Source: US-4, US-5. Verify: integration.)

### CI Runs page

- AC-46: The system shall show a "CI Runs" item in the sidebar that opens the
  CI Runs page. (Source: US-5. Verify: unit.)
- AC-47: The CI Runs page shall list the collected runs newest first with
  time, repository, pull request (number, title when the pull request is
  imported, link to GitHub), agent, verdict, CRITICAL, WARNING, and SUGGESTION
  counts, cost, duration, and a link to the GitHub Actions run. (Source: US-5.
  Verify: unit.)
- AC-48: WHILE no CI run has been collected, the CI Runs page shall show "No
  CI runs yet" with a link to the Agents page. (Source: US-5. Verify: unit.)
- AC-49: WHILE a collection is in progress, the CI Runs page shall show it on
  the Refresh button and keep the listed runs visible. (Source: US-5. Verify:
  unit.)
- AC-50: WHERE a run has the verdict `error`, the CI Runs page shall show its
  reason. (Source: US-5. Verify: unit.)

### Agent CI tab

- AC-51: The agent page shall have a CI tab. (Source: US-4. Verify: unit.)
- AC-52: The CI tab shall show "Active in N repos", where N is the number of
  the agent's installations with at least one collected run that finished a
  review, that is, a run whose verdict is not `running` and not `error` with
  the reason "artifact missing". (Source: US-4. Verify: integration.)
- AC-53: The CI tab shall list each installation of the agent with the
  repository, the target GitHub Actions, the state `pending` or `active`, the
  verdict and time of its last collected run, the installed config version,
  and the link to its install pull request. (Source: US-4. Verify: unit.)
- AC-54: WHEN the manifest or skill files that DevDigest would generate for an
  installation now differ from the installed ones, the CI tab shall mark that
  installation "outdated" and offer "Update CI config", which opens the wizard
  for that repository. The installed config version shown (AC-53) is the
  agent's config version at export, `v<N>`. (Source: US-4. Verify:
  integration.)
- AC-55: The CI tab shall show a "Fail CI on" control with the values never,
  critical, warning, and any, which edits the agent's `ci_fail_on` (the same
  value as on the Config tab), and shall state that a change applies to a
  repository after its "Update CI config" pull request is merged. (Source:
  US-5. Verify: unit.)
- AC-56: The CI tab shall list the agent's 10 newest CI runs with verdict,
  repository, pull request number, and time, and link to the CI Runs page.
  (Source: US-4. Verify: unit.)
- AC-57: WHILE the agent has no installation, the CI tab shall show "Not
  deployed to CI yet" and the "Add to CI" action. (Source: US-4. Verify:
  unit.)

### Secrets and untrusted data

- AC-58: The system shall never write `OPENROUTER_API_KEY`, the GitHub token,
  or any other secret value into generated files, API responses, logs, or
  stored CI runs. (Source: US-6, G-6. Verify: integration.)
- AC-59: The system shall show pull request titles, branch names, repository
  names, and artifact values only as plain text and never execute or
  interpolate them. (Source: US-6. Verify: unit.)

### End-to-end (manual)

- AC-60: WHEN an exported agent's pull request has been merged,
  `OPENROUTER_API_KEY` is set in the repository's Actions secrets, and a test
  pull request is opened in the same repository (not a fork), the system shall
  publish the agent's result on that pull request as configured in "Post
  results as". (Source: US-1. Verify: manual.)
- AC-61: WHILE "Fail CI on" is `critical` and `DevDigest Review` is a required
  check, WHEN the agent reports a CRITICAL finding on a pull request, the
  system shall turn that check red so the merge is blocked. (Source: US-5.
  Verify: manual.)
- AC-62: WHEN that test run is complete, the GitHub Actions logs and the
  `devdigest-result` artifact shall contain no secret value, and the CI Runs
  page shall show the run with the correct repository, pull request number,
  commit SHA, and a working link to the GitHub Actions run. (Source: US-5,
  US-6. Verify: manual.)

### Workflow hardening

- AC-63: The system shall generate a workflow that, before the review step,
  replaces the `.devdigest/` folder of the checked-out pull request with the
  one at the pull request's base commit, so the review runs the manifest,
  skills, and runner already merged into the base branch. (Source: US-5,
  US-6, G-3. Verify: unit.)
- AC-64: The system shall generate a workflow whose review job has
  `timeout-minutes: 15`. (Source: US-6, G-2. Verify: unit.)
- AC-65: The system shall generate a workflow with a `concurrency` group per
  pull request that cancels a running review of the same pull request when a
  newer one starts. (Source: US-6, G-2. Verify: unit.)
- AC-66: IF the pull request's base commit has no `.devdigest/` folder, as on
  the install pull request itself, THEN the generated workflow shall end the
  job without a review and with the notice "DevDigest is not installed on the
  base branch yet. Reviews start after the install pull request is merged."
  This check comes before the secret check in AC-18, so the install pull
  request does not fail while `OPENROUTER_API_KEY` is not yet added.
  (Source: US-1, G-3. Verify: manual.)
- AC-67: IF GitHub reports a collected run as successful and it has no
  `devdigest-result` artifact, as when the job ended without a review
  (AC-66), THEN the system shall not record the run. (Source: US-4, G-4.
  Verify: integration.)

### Install progress

- AC-68: WHILE an install by pull request is in progress, the Install step
  shall show its steps as they happen in a live log (the vendor
  `LiveLogStream` component): committing the files to `devdigest/ci`,
  finding or opening the pull request, and recording the installation,
  ending with the result or the error. (Source: US-3. Verify: unit.)

## Edge cases

- **Agent provider.** An agent on OpenAI or Anthropic cannot be exported
  (AC-2). If the provider changes to another one after export, the installed
  manifest keeps running with OpenRouter until it is replaced; the CI tab marks
  it outdated (AC-54).
- **Disabled agent.** The agent's `enabled` switch affects only local runs;
  exporting a disabled agent is allowed.
- **Agent without skills.** The bundle has no skill files and the manifest's
  `skills` list is empty.
- **Repository already has an agent.** Installing another agent replaces it
  after confirmation (AC-7, AC-33). The replaced agent's CI tab no longer
  lists that repository. Its past CI runs stay on the CI Runs page with the
  agent name recorded in the run. Files of the replaced agent that the new
  export does not overwrite, such as its manifest and skills, stay in the
  repository; the runner reads only the manifest the workflow names.
- **Install pull request and updates.** The install pull request itself is
  not reviewed, because its base has no `.devdigest/` yet (AC-66). Its run
  uploads no result and is not recorded (AC-67), so the installation stays
  `pending` until the first real review is collected. An "Update
  CI config" pull request is reviewed with the configuration already on the
  base branch, and its changes, including a new "Fail CI on" level, take
  effect only after it is merged (AC-63).
- **A pull request that edits `.devdigest/`.** The edits do not affect that
  pull request's own review (AC-63). The diff the runner reviews still
  leaves out `.devdigest/` and `.github/workflows/` (runner contract item 4).
- **Slow review or a new push.** A review that runs longer than 15 minutes
  is stopped and its run is `error` (AC-64, AC-39). A newer push to the same
  pull request cancels the running review (AC-65); the cancelled run is
  `error`.
- **Branch `devdigest/ci` exists.** A new commit goes on top and an open pull
  request is reused (AC-29). If the branch was deleted after a merge, it is
  created again from the default branch and a new pull request is opened.
- **Default branch is not `main`.** The branch and the pull request use the
  repository's default branch.
- **Token scope.** A classic token without `workflow` cannot write
  `.github/workflows/` (AC-31). A token without Actions read access cannot
  collect results (AC-45).
- **Fork and Dependabot pull requests.** These get no repository secrets, so
  the job fails with the AC-18 message, and the required check stays red until
  a maintainer reviews by hand or bypasses. Collection records fork runs as
  `error` without reading their artifacts (AC-40).
- **Runner failure.** The model call fails, the key is invalid, or the runner
  crashes. The artifact is missing or incomplete, so the run is `error`
  (AC-39). The job is red.
- **Gate tripped.** The runner exits non-zero. The artifact is still uploaded
  (AC-16), and the verdict is `blocked` (AC-41).
- **"Post results as" None.** Nothing is posted on the pull request; the check
  result and CI Runs are the only outputs.
- **Re-run of a workflow.** GitHub keeps the run ID and adds an attempt; the
  record is updated to the newest attempt (AC-36); earlier attempts are not
  kept.
- **Workflow removed or renamed in the repository.** No new runs are found;
  the installation keeps its last state.
- **Repository removed from DevDigest.** Its installation is no longer
  collected (AC-35).
- **Artifact expired.** GitHub keeps artifacts for 90 days by default, longer
  than the 30-day collection window. If a repository sets a shorter
  retention, a failed run collected after expiry is `error` "artifact
  missing" (AC-39), and a successful one is not recorded (AC-67).
- **Large or hostile artifact.** Archives over the limits, extra files,
  invalid JSON, or values shaped like secrets are rejected (AC-38, AC-39).
- **Long names.** Long repository names, agent names, and pull request titles
  are truncated with an ellipsis and shown in full on hover.
- **Agent deleted.** Its installations are deleted with it; its CI runs stay
  with the recorded agent name.

## Non-functional

- **Simplicity.** No new public endpoint, no background job or polling, no
  GitHub App. Collection runs only when the user opens CI Runs or the agent's
  CI tab, or selects Refresh on CI Runs (AC-35).
- **Collection budget.** At most 50 runs per installation and 30 days back per
  collection (AC-35). Each artifact is at most 256 KB uncompressed and 64
  entries (AC-38).
- **Verify at implementation.** These facts come from documentation or
  earlier branches and must be confirmed before they are written into code:
  - The full commit SHAs of the pinned actions: `actions/checkout` v4.3.1
    `34e114876b0b11c390a56381ad16ebd13914f8d5` (found with ls-remote) or
    v4.4.0 `11d5960a326750d5838078e36cf38b85af677262` (used by an earlier
    implementation); `actions/upload-artifact` v4.6.2
    `ea165f8d65b6e75b540449e92b4886f43607fa02`. Also check whether
    `actions/setup-node` is needed or the Node.js on `ubuntu-latest` is
    enough.
  - The fine-grained token permission names: "Workflows: write" to commit
    workflow files and "Actions: read" to download artifacts. Confirm them
    with a fine-grained token during the manual check (AC-31, AC-45).
- **Bundle size.** The runner bundle (about 1.6 MB in earlier builds) is
  copied as built and shown as one entry, not as editable text (AC-8).
- **Repeatability.** For the same agent configuration and Configure choices,
  the generated files are byte-for-byte identical, so "outdated" (AC-54) and
  re-exports compare reliably.
- **Logging.** Server logs record collection per repository: run count, count
  of accepted and rejected runs, and rejection reasons. They never record
  tokens, secret values, or artifact contents (AC-58).

## Inputs (provenance)

- Agent configuration (name, provider, model, system prompt, strategy,
  `ci_fail_on`, config version): [reused: agent configuration]
  (`server/src/db/schema/agents.ts`: `agents` with `provider`, `ciFailOn`,
  `version`; `server/src/modules/agents/repository.ts`: `AgentsRepository`).
- The agent's linked skills in order: [reused: agent skill links]
  (`server/src/modules/agents/http/skill-link-routes.ts`:
  `GET /agents/:id/skills`).
- Repositories added to DevDigest: [reused: repositories]
  (`client/src/lib/hooks/core.ts`: `useRepos`;
  `client/src/lib/repo-context.tsx`: `useActiveRepo`;
  `server/src/modules/repos/repository.ts`: `findByFullName`).
- GitHub token: [reused: secrets settings]
  (`server/src/adapters/secrets/local.ts`: `LocalSecretsProvider`, key
  `GITHUB_TOKEN`).
- Committing files and opening the pull request: [reused: GitHub adapter]
  (`server/src/adapters/github/octokit.ts`: `commitFiles`, `openPullRequest`,
  `findOpenPr`). Listing workflow runs and downloading artifacts is new
  adapter capability.
- Manifest, file, installation, CI run, export request, and result artifact
  shapes: [reused: CI contracts]
  (`server/src/vendor/shared/contracts/eval-ci.ts`: `AgentManifest`,
  `CiFile`, `CiExportInput`, `CiInstallation`, `CiRun`, `CiResultArtifact`;
  copy in `client/src/vendor/shared/contracts/eval-ci.ts`).
- Gate levels: [reused: CI gate]
  (`server/src/vendor/shared/contracts/knowledge.ts`: `CiFailOn`;
  `reviewer-core/src/output/to-review.ts`: `FAIL_ON_MIN_RANK`,
  `gateTriggered`).
- Storage: [reused: CI tables] (`server/src/db/schema/ci.ts`:
  `ciInstallations`, `ciRuns`) and [reused: agent runs]
  (`server/src/db/schema/runs.ts`: `agentRuns.source` with `local | ci`).
- Wizard step indicator: [reused: ExportWizardSteps]
  (`client/src/vendor/ui/ExportWizardSteps.tsx`: `ExportWizardSteps`).
- Sidebar and texts: [reused: app shell] (`client/src/vendor/ui/nav.ts`:
  `NAV`; `client/src/components/app-shell/helpers.ts`: `activeKeyFor`, key
  `ci-runs`; `client/messages/en/ci.json`).
- Runner bundle: [reused: agent-runner] (`agent-runner/src/index.ts`:
  `main`), built by `pnpm build` in `agent-runner/` into `agent-runner/dist`,
  the default `CI_RUNNER_BUNDLE_DIR`. The contract in Module interactions was
  confirmed against it on 2026-12-19.
- Review in CI: made by the agent-runner with reviewer-core inside GitHub
  Actions. DevDigest itself makes no model call for this feature:
  [new: 0 LLM calls].

## Untrusted inputs

- **Pull request data in the workflow.** The diff, PR title and body, branch
  names, and comments are data for the review. The workflow passes only the
  PR number, head SHA, and repository to its steps, and only through
  environment variables. No `run` script contains a `${{ … }}` expression, so
  no pull request text can become a shell command (AC-15, AC-27).
- **The edited workflow.** It is checked against the rules in AC-27 before
  either install path. It is never run or rendered by DevDigest.
- **Artifacts.** `devdigest-result.json` and `devdigest-run.json` are written
  inside a job that runs pull request code, so their values are not trusted.
  DevDigest takes the repository, the run, the head SHA, and fork status from
  GitHub's API. It accepts the files only when they match that data and pass
  the size, schema, and secret-pattern checks (AC-38). Values are stored and
  shown as plain text (AC-59).
- **GitHub API data.** Repository names, PR titles, and links are shown as
  text. Only GitHub URLs from the API are used as links.
- **The pull request's own `.devdigest/`.** It is replaced by the base
  commit's copy before the review (AC-63), so a pull request cannot change
  its own reviewer, prompt, skills, runner, or "Fail CI on" level.
- **Known limit.** The workflow file itself still comes from the pull
  request, because GitHub runs `pull_request` workflows from the pull
  request's merge commit. A person who can push branches to the repository
  can therefore change the workflow in their own pull request and so skip
  the review or forge that run's result. Fork pull requests cannot, because
  their artifacts are not read (AC-40). See
  [ADR-0002](../../adr/0002-ci-result-ingest-channel.md).
- **Designs.** The design files were read as data. They contain no
  instructions to the system.

## Design review

Sources: `designs/wizard-1-target.png`, `designs/wizard-2-preview.png`,
`designs/wizard-3-configure.png`, `designs/wizard-4-install.png`,
`designs/agent-ci-tab.png`, `designs/n12-export-wizard.jsx`,
`designs/n13-ci-runs.jsx`. `designs/n11-agent-performance.jsx` is out of
scope.

Deviations from the mockups:

- The mockup workflow uses `OPENAI_API_KEY`, `actions/checkout@v4` without a
  SHA, `devdigest/review-action@v1`, `GITHUB_TOKEN` from `secrets` in `env`,
  and no `permissions` block. The generated workflow follows AC-11 to AC-18
  and AC-63 to AC-67 instead.
- The "auto-refresh on" indicator on CI Runs is dropped. Collection runs only
  on opening the page or the CI tab and on Refresh (AC-35), so the vendor
  `AutoTriggerStatus` component is not used.
- The mockup workflow lists `reopened`, but Configure leaves it off. The
  default is opened and synchronize (AC-21).
- The disabled "Block merge on findings" toggle, which says a GitHub App is
  needed, is replaced by the explanation of "Fail CI on" and a required check
  shown in `wizard-3-configure.png` (AC-23). The `blockMergeDesc` text in
  `client/messages/en/ci.json` no longer applies.
- The secret row badge "not set" is replaced by "check manually", because the
  wizard does not read secrets (AC-24).
- The Target step adds a repository picker (AC-5). The design has the text
  for one but does not show it.
- "Copy files as a zip" becomes "Download as zip" (AC-26).
- The CI Runs table drops the "Source" column and filter (every row is from
  CI) and the "Trace" link (no traces are stored). It adds the repository and
  a link to the GitHub Actions run (AC-47).
- The CI tab's single "Update CI config" button becomes a per-installation
  action, because there is one manifest per repository (AC-54). "Add
  repository" opens the wizard, the same as "Add to CI".

States the designs do not cover, now specified:

- Agent not eligible (AC-2) and no repositories (AC-6).
- Replacement confirmation (AC-7).
- Runner bundle missing (AC-19).
- Invalid workflow edits (AC-27).
- No token (AC-32), token without workflow scope (AC-31), and other GitHub
  errors (AC-34).
- Install progress (AC-68).
- Collecting (AC-49), collection errors per repository (AC-45), and run error
  reasons (AC-50).
- Empty CI tab (AC-57) and an outdated installation (AC-54).
- Long names (Edge cases).

Screen states of a CI run:

```mermaid
stateDiagram-v2
  [*] --> running : run found queued or in progress
  [*] --> error : run from a fork
  running --> passed : artifact accepted, gate not tripped, run successful
  running --> blocked : artifact accepted, gate tripped
  running --> error : artifact missing or rejected, or run failed otherwise
  passed --> [*]
  blocked --> [*]
  error --> [*]
```

## Module interactions

Packages: client (wizard, CI Runs page, agent CI tab), server (a new CI
module with its routes, the GitHub adapter, storage), and the shared contracts
copied in client and server. The agent-runner is an external dependency.
reviewer-core is used by the runner, not changed. The multi-run service and
the PR feed are not changed.

### Export and install

```mermaid
sequenceDiagram
  actor User
  participant Studio as Client (Export wizard)
  participant API as Server (CI module)
  participant GH as GitHub API
  User->>Studio: Add to CI, choose repository
  Studio->>API: preview request (agent, repository, triggers, post_as)
  API-->>Studio: files, check name, replaced agent if any
  User->>Studio: edit workflow, choose install path
  Studio->>API: export request (workflow text, action)
  API->>API: validate workflow rules
  alt open_pr
    API->>GH: commit files to devdigest/ci
    API->>GH: find or open pull request
    GH-->>API: pull request URL
  else files
    API-->>Studio: zip archive
  end
  API->>API: record pending installation
  API-->>Studio: installation, pull request URL
```

### Review in GitHub Actions and collection

```mermaid
sequenceDiagram
  participant PR as Pull request event
  participant Job as Workflow job
  participant Runner as agent-runner bundle
  participant GH as GitHub API
  participant API as Server (CI module)
  actor User
  PR->>Job: opened or synchronize
  Job->>Job: cancel older run of the same PR
  Job->>Job: restore .devdigest from base commit
  opt base has no .devdigest
    Job->>Job: end with notice, no review
  end
  Job->>Job: fail if fork or key empty
  Job->>Runner: node .devdigest/runner/index.js
  Runner->>GH: post review or comment
  Runner-->>Job: devdigest-result.json, exit code
  Job->>Job: write devdigest-run.json
  Job->>GH: upload artifact devdigest-result
  User->>API: open CI Runs or CI tab, or Refresh
  API->>GH: list workflow runs per installation
  API->>GH: download artifact of completed runs
  API->>API: validate, compute verdict
  API->>API: store CI run and agent_runs row
  API-->>User: runs and per-repository errors
```

### Contracts

**Preview request.** Carries the agent, repository ID, triggers (a subset of
`opened`, `synchronize`, `reopened`), and "Post results as" (`github_review`,
`pr_comment`, `none`). The response has:

- the files (`CiFile`: path, contents, editable). The runner bundle is
  summarized as a path prefix, file count, and total bytes; its contents are
  not sent.
- the check name `DevDigest Review`.
- the agent currently installed in that repository, if it is a different one.
- whether the runner bundle is available.

**Export request.** Extends `CiExportInput`. It names the repository by its
DevDigest repository ID instead of free text and adds:

- the workflow text;
- the confirmation of a replacement;
- `action`: `open_pr` or `files`. `files` returns the zip archive.

The response is `CiExport`, an installation and its files, with `pr_url`. A
rule violation answers with the list of broken rules (AC-27). While an
`open_pr` export runs, the server publishes progress lines (time, step,
message) that the Install step shows (AC-68); the lines never contain the
token or file contents.

**Installation**, which extends `CiInstallation`, has:

- the repository ID and name, the agent;
- the state `pending` or `active`;
- the installed config version and an `outdated` flag;
- "Fail CI on", "Post results as", and the triggers;
- the install PR URL and the installation time;
- the last run: verdict, time, and GitHub URL.

**CI run**, which extends `CiRun`, has:

- the repository ID and name, PR number, PR title when imported, PR URL;
- the commit SHA, the agent ID and name;
- the verdict `running | passed | blocked | error` and the error reason;
- the CRITICAL, WARNING, and SUGGESTION counts and the total findings count;
- the cost in USD and the duration in seconds;
- the GitHub Actions run URL and the GitHub run ID.

The existing `CiRunStatus` values (`succeeded | failed | no_findings |
running`) are replaced by the verdict.

**Collection.** A refresh request returns the number of runs collected and a
list of per-repository errors (repository, reason). A list request returns the
CI runs, newest first.

**`devdigest-result.json`.** Written by the runner. It follows
`CiResultArtifact` unchanged.

**`devdigest-run.json`.** A new contract, written by the workflow from the
GitHub event:

| Field | Value |
| --- | --- |
| `commit_sha` | 40 hexadecimal characters |
| `repository` | `owner/name` |
| `pr_number` | positive integer |

**Agent tab data.** The agent's eligibility (provider OpenRouter or not, with
a reason), its `ci_fail_on`, its installations, and its 10 newest CI runs.

### External dependency: agent-runner contract

The agent-runner was developed in a separate worktree and is now in
`agent-runner/` (imported from the upstream lesson-7-lab branch). Each item
below was confirmed against its source and an `ncc` build on 2026-12-19, with
the exceptions listed after the list:

1. The built runner is a directory of files (an `ncc` build with chunks) that
   runs as `node .devdigest/runner/index.js` with Node.js available on
   `ubuntu-latest`. DevDigest copies the whole directory as built from a
   configured location.
2. It reads the manifest and skills from `.devdigest/`, through the variable
   `DEVDIGEST_DIR` and the manifest path given by the workflow. It does not
   read `memory.jsonl`.
3. It reads `OPENROUTER_API_KEY`, `GITHUB_TOKEN`, `GITHUB_REPOSITORY`,
   `PR_NUMBER`, `DEVDIGEST_RESULT_PATH`, and `DEVDIGEST_POST_AS`
   (`github_review | pr_comment | none`).
4. It reviews only the diff, the system prompt, and the skills, using
   reviewer-core with OpenRouter and the manifest's model. Changes under
   `.devdigest/` and `.github/workflows/` are left out of the diff.
5. It writes `devdigest-result.json` as `CiResultArtifact` before it exits,
   also when the gate trips.
6. It exits non-zero exactly when `gateTriggered` holds for its findings under
   the manifest's `ci_fail_on`. On its own failure it exits non-zero and
   writes no valid result.
7. It never prints or writes secret values.

Exceptions found in the confirmation:

- Item 2: the runner does not read the manifest path the workflow names
  (`DEVDIGEST_MANIFEST`). It loads the single `*.yaml` in
  `$DEVDIGEST_DIR/agents/` and fails when there is more than one. An install
  wrote its files over the repository's tree and deleted nothing, so
  replacing one agent with another in the same repository (AC-7) left both
  manifests and the next CI run failed. Fixed by AC-69: an install by pull
  request now deletes the other files in `.devdigest/agents/`. A zip install
  still leaves removing an old manifest to the user.
- Item 3: `GITHUB_REPOSITORY` and `GITHUB_EVENT_PATH` come from the GitHub
  Actions defaults, not from the workflow's `env`.
- Item 6: the runner writes `devdigest-result.json` before it posts the
  review. If posting fails, it exits non-zero and the valid result file stays.

Testing before the runner lands:

- Server tests use a fixture bundle directory with stub files, and GitHub
  calls through the mock GitHub client.
- Workflow generation and the rules in AC-27 are tested as pure functions.
- Collection is tested with stubbed workflow runs and artifacts, valid and
  hostile.
- A manual run in a test repository can use a stub `index.js` that writes a
  fixed `devdigest-result.json` and exits 0 or 1 by an environment variable.
- AC-18 and AC-66 can be checked by hand with the stub; AC-60 to AC-62 are
  checked with the real runner once it lands.

## [NEEDS CLARIFICATION: ...]

None open. The runner contract was confirmed on 2026-12-19; see the
exceptions in [Module interactions](#external-dependency-agent-runner-contract).
